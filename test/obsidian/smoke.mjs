import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeCli, manifest, open, root, wait } from './harness.mjs';

const alive = pid => { try { return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const row = (s, id) => s.locator(`[data-provider="${id}"]`);
const state = (s, id, value) => s.waitForSelector(`[data-provider="${id}"][data-state="${value}"]`, { timeout: 40000 });
const useFake = async (s, id) => {
  const tool = row(s, id);
  await tool.evaluate(el => { const folded = el.closest('.crosscheck-absent'); if (folded) folded.open = true; });
  await tool.locator('summary').click();
  await tool.locator('input').fill(fakeCli);
};
const testQuestion = async (s, id) => {
  const tool = row(s, id);
  await tool.getByRole('button', { name: 'Test', exact: true }).click();
  assert.equal(await tool.locator('.crosscheck-test pre').textContent(), 'Reply with the single word: ready');
  await tool.getByRole('button', { name: 'Send test question' }).click();
};

// 1. What tools that do not answer look like. Real ones are never reached, see harness.mjs.
let o = await open();
console.log('loaded', manifest.id, 'in', await o.page.title());
let s = await o.openSettings();
await s.waitForFunction(() => { const r = [...document.querySelectorAll('[data-provider]')]; return r.length && r.every(e => e.dataset.state !== 'checking'); }, null, { timeout: 40000, polling: 200 });
for (const id of ['perplexity', 'codex', 'claude']) console.log(id, '->', await row(s, id).getAttribute('data-state'), '|', await row(s, id).locator('.setting-item-description').innerText());
for (const id of ['perplexity', 'codex', 'claude']) assert.equal(await row(s, id).getAttribute('data-state'), 'broken', 'only the stand-in that does nothing is reached');
await o.shot('settings-dark', s);

// 2. A stand-in tool answers through the real UI.
await useFake(s, 'codex');
await testQuestion(s, 'codex');
await state(s, 'codex', 'answered');
await o.shot('settings-answered', s);
assert.deepEqual(o.errors, []);
await o.close();

// 3. The app crashes during a run. The next start must clean up.
const box = mkdtempSync(path.join(tmpdir(), 'smoke-'));
const pids = path.join(box, 'pids');
o = await open({ env: { FAKE_MODE: 'stubborn', FAKE_PIDS: pids, TMPDIR: box }, dark: false });
s = await o.openSettings();
await useFake(s, 'codex');
await testQuestion(s, 'codex');
for (let i = 0; i < 60 && !existsSync(pids); i++) await wait(100);
await wait(1500);
const running = readFileSync(pids, 'utf8').split(' ').map(Number);
await o.shot('settings-light-running', s);
await o.close({ kill: true, keep: true });
console.log('after crash, still running:', running.map(alive));
o = await open({ vault: o.vault, env: { TMPDIR: box } });
await wait(1500);
console.log('after restart, still running:', running.map(alive));
assert.ok(running.every(pid => !alive(pid)));
assert.deepEqual(readdirSync(box).filter(name => name.startsWith('crosscheck-')), []);
await o.close();

// 4. The same while an added program answers. Its answer is in a file by then. For a draft of an agent it is not even started.
const runs = () => readdirSync(box).filter(name => name.startsWith('crosscheck-run-')), slow = path.join(root, 'test/fixtures/fake-program.mjs');
o = await open({ env: { TMPDIR: box, XDG_STATE_HOME: path.join(box, 'state') } });
const [mine, answer] = await o.page.evaluate(async ([id, file]) => {
  const { store } = window.app.plugins.plugins[id], value = r => { if (!r.ok) throw new Error(r.message); return r.value; };
  value(store.agents.turnOn(true));
  const provider = value(await store.saveOwn({ kind: 'program', name: 'Mine', file, args: ['slow'] }, ''));
  return [provider, store.drafter.prepare({ provider, wish: 'Tidy my notes', now: { name: '', job: '', instructions: '' } })];
}, [manifest.id, slow]);
assert.equal(answer.ok, false);
assert.match(answer.message, /cannot write drafts/);
assert.deepEqual(runs(), []);
s = await o.openSettings();
await testQuestion(s, mine);
const draft = () => path.join(box, runs()[0], 'answer');
for (let i = 0; i < 100 && !(runs().length && existsSync(draft()) && readFileSync(draft(), 'utf8')); i++) await wait(100);
assert.equal(readFileSync(draft(), 'utf8'), 'Half of an\n');
assert.deepEqual([statSync(draft()).mode & 0o777, statSync(path.dirname(draft())).mode & 0o777], [0o600, 0o700], 'only for this user');
await o.close({ kill: true, keep: true });
assert.equal(runs().length, 1, 'the crash leaves it');
o = await open({ vault: o.vault, env: { TMPDIR: box, XDG_STATE_HOME: path.join(box, 'state') } });
for (let i = 0; i < 50 && runs().length; i++) await wait(100);
assert.deepEqual(runs(), [], 'the next start in this vault deletes it');
await o.close();
console.log('an answer of an added program: its folder is gone after a crash and a restart');
rmSync(box, { recursive: true, force: true });
console.log('ok');

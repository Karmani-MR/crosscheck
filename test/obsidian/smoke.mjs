import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeCli, manifest, open, wait } from './harness.mjs';

const alive = pid => { try { return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const row = (o, id) => o.page.locator(`[data-provider="${id}"]`);
const state = (o, id, value) => o.page.waitForSelector(`[data-provider="${id}"][data-state="${value}"]`, { timeout: 40000 });
const useFake = async (o, id) => { await row(o, id).locator('input').fill(fakeCli); };

// 1. Real tools, exactly as found on this computer.
let o = await open();
console.log('loaded', manifest.id, 'in', await o.page.title());
await o.openSettings();
await o.page.waitForFunction(() => { const r = [...document.querySelectorAll('[data-provider]')]; return r.length && r.every(e => e.dataset.state !== 'checking'); }, null, { timeout: 40000 });
for (const id of ['perplexity', 'codex', 'claude']) console.log(id, '->', await row(o, id).getAttribute('data-state'), '|', await row(o, id).locator('.setting-item-description').innerText());
await o.shot('settings-dark');

// 2. A stand-in tool answers through the real UI.
await useFake(o, 'codex');
await row(o, 'codex').getByRole('button', { name: 'Send test question' }).click();
await state(o, 'codex', 'answered');
await o.shot('settings-answered');
assert.deepEqual(o.errors, []);
await o.close();

// 3. The app crashes during a run. The next start must clean up.
const box = mkdtempSync(path.join(tmpdir(), 'smoke-'));
const pids = path.join(box, 'pids');
o = await open({ env: { FAKE_MODE: 'stubborn', FAKE_PIDS: pids, TMPDIR: box }, dark: false });
await o.openSettings();
await useFake(o, 'codex');
await row(o, 'codex').getByRole('button', { name: 'Send test question' }).click();
for (let i = 0; i < 60 && !existsSync(pids); i++) await wait(100);
await wait(1500);
const running = readFileSync(pids, 'utf8').split(' ').map(Number);
await o.shot('settings-light-running');
await o.close({ kill: true, keep: true });
console.log('after crash, still running:', running.map(alive));
o = await open({ vault: o.vault, env: { TMPDIR: box } });
await wait(1500);
console.log('after restart, still running:', running.map(alive));
assert.ok(running.every(pid => !alive(pid)));
assert.deepEqual(readdirSync(box).filter(name => name.startsWith('crosscheck-')), []);
await o.close();
rmSync(box, { recursive: true, force: true });
console.log('ok');

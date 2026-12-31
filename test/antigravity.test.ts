import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { antigravity } from '../src/providers/antigravity';
import type { Host } from '../src/runtime/locate';
import { check, listModels, run, type RunInput } from '../src/runtime/run';

const box = mkdtempSync(path.join(tmpdir(), 'antigravity-test-'));
after(() => rmSync(box, { recursive: true, force: true }));
const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX system' };
const file = path.resolve('test/fixtures/fake-agy.mjs');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const on = (mode: string, extra = {}): Host => ({ env: { PATH: process.env.PATH, FAKE_MODE: mode, ...extra }, home: box, shellPath: async () => '' });
type Kept = { status: string; message: string; partial: string; text: string };
const go = async (mode: string, more: Partial<RunInput> = {}, extra = {}) =>
  await run({ provider: antigravity, prompt: 'hello', file, timeoutSeconds: 60, graceMs: 300, host: on(mode, extra), ...more }) as unknown as Kept;
const gone = async (pid: number) => { for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); } catch { return true; } await wait(50); } return false; };

test('Antigravity: the question is one line on standard input only, beside an agent without tools', posixOnly, async () => {
  const prompt = '$(touch /tmp/pwned) `id` "; rm -rf ~ #\n--dangerously-skip-permissions\n{"event":"user"}\r\n\u{1F30A}\\';
  const { status, text, message } = await go('echo', { prompt, model: 'gemini-made-up-high' });
  assert.equal(status, 'answered', message);
  const got = JSON.parse(text);
  assert.equal(got.sent.indexOf('\n'), got.sent.length - 1);
  assert.deepEqual(JSON.parse(got.sent), { event: 'user', message: { content: prompt } });
  assert.ok(!got.args.join(' ').includes('rm -rf') && got.args[got.args.indexOf('--model') + 1] === 'gemini-made-up-high');
  assert.deepEqual(got.folder, ['.agents', '.agents/agents', '.agents/agents/crosscheck.md']);
  assert.match(got.agent, /\ntools: \[\]\nexcludeDefaultComponents: true\n/);
  assert.ok(!got.agent.includes('rm -rf'));
});

test('Antigravity: pieces are put together, and nothing after the end is added', posixOnly, async () => {
  assert.equal((await go('pieces')).text, 'Half of it, and the rest.');
  assert.equal((await go('talks-on')).text, 'Whole.');
});

test('Antigravity: only its own word for success counts', posixOnly, async () => {
  for (const [mode, status, message, partial] of [
    ['cut-off', 'failed', /ended before finishing/, 'Half of it'], ['empty', 'failed', /./, ''], ['fails', 'failed', /Out of quota/, 'Half'],
    ['canceled', 'failed', /CANCELED/, 'Half'], ['signed-out', 'signed-out', /agy login/, ''],
  ] as const) {
    const outcome = await go(mode);
    assert.deepEqual([outcome.status, outcome.partial], [status, partial], mode);
    assert.match(outcome.message, message, mode);
    assert.ok(!outcome.message.includes('abc123secret'));
  }
});

test('Antigravity: without the settings in effect, with a tool used, or when it asks, the run ends at once', posixOnly, async () => {
  for (const [mode, status, message] of [
    ['wrong-agent', 'failed', /did not take/], ['wrong-mode', 'failed', /did not take/], ['no-start', 'failed', /did not say how/],
    ['uses-tool', 'failed', /used a tool \(read_file\)/], ['open-tool', 'failed', /used a tool \(read_file\)/], ['sub-agent', 'failed', /used a tool/], ['asks', 'needs-you', /never gives it/],
  ] as const) {
    const pids = path.join(box, mode), outcome = await go(mode, {}, { FAKE_PIDS: pids });
    assert.deepEqual([outcome.status, outcome.partial], [status, mode === 'open-tool' ? 'I read it.' : ''], mode);
    assert.match(outcome.message, message, mode);
    assert.ok(await gone(Number(readFileSync(pids, 'utf8'))), `${mode} still runs`);
  }
  assert.equal((await go('refused-tool')).text, 'Without it, then.');
  // The stand-in, like the real one should, falls back to its own agent if the file is missing.
  assert.equal((await go('echo', { provider: { ...antigravity, files: {} } })).status, 'failed');
});

test('Antigravity: Stop ends one that ignores signals', posixOnly, async () => {
  const pids = path.join(box, 'stop'), control = new AbortController();
  const outcome = await go('waits', { signal: control.signal, onEvent: event => { if (event.type === 'answer') control.abort(); } }, { FAKE_PIDS: pids });
  assert.deepEqual([outcome.status, outcome.partial], ['stopped', 'so far']);
  assert.ok(await gone(Number(readFileSync(pids, 'utf8'))));
});

test('Antigravity: what its sign-in check and its list may say', posixOnly, async () => {
  assert.equal((await check(antigravity, file, on('echo'))).state, 'unknown');
  assert.equal((await check(antigravity, file, on('echo'), {})).state, 'signed-in');
  assert.equal((await check(antigravity, file, on('signed-out'), {})).state, 'signed-out');
  assert.match((await check(antigravity, file, on('other-tool'), {})).message!, /does not say it is/);
  assert.deepEqual(await listModels(antigravity, file, on('other-tool')), []);
  assert.equal((await go('other-tool')).status, 'failed');
  assert.deepEqual(await listModels(antigravity, file, on('echo')), [{ id: 'gemini-made-up-high', name: 'Gemini Made-up (High)' }, { id: 'gemini-made-up-low', name: 'Gemini Made-up (Low)' }]);
  assert.deepEqual(await listModels(antigravity, file, on('signed-out')), []);
  assert.equal(antigravity.auth.read({ code: 1, stdout: '', stderr: 'network error' }), 'unknown');
  assert.equal(antigravity.auth.read({ code: null, stdout: '', stderr: '' }), 'unknown');
});

test('Antigravity keeps a valid ID but drops key-like or hidden model labels', () => {
  const models = antigravity.models;
  assert.ok(models && 'args' in models);
  for (const label of ['AIza' + 'example'.repeat(5), 'Model sk-' + 'example'.repeat(3), 'Model\u202eName', 'Model\u0007Name', 'Model\u200bName']) {
    assert.deepEqual(models.read({ code: 0, stdout: 'model-1  ' + label, stderr: '' }), [{ id: 'model-1', name: 'model-1' }]);
  }
});

test('Antigravity is started strict, and never with a flag that skips permissions', () => {
  const args = antigravity.args({ timeoutSeconds: 60 }), settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
  assert.equal(settings.toolPermission, 'strict');
  assert.deepEqual(settings.permissions.allow, []);
  for (const it of ['read_file', 'write_file', 'command', 'read_url', 'execute_url', 'mcp']) assert.ok(settings.permissions.deny.includes(`${it}(*)`), it);
  assert.ok(!/skip-permissions|always-proceed/.test(args.join(' ')));
  assert.match(antigravity.limits, /also starts the add-ons you set up in it.*cannot stop that/);
  assert.match(antigravity.limits, /~\/\.gemini/);
});

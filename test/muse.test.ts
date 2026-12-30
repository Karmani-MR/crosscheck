import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { muse } from '../src/providers/muse';
import type { Host } from '../src/runtime/locate';
import { check, listModels, run, type RunInput } from '../src/runtime/run';

const box = mkdtempSync(path.join(tmpdir(), 'muse-test-'));
after(() => rmSync(box, { recursive: true, force: true }));
const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX system' };
const file = path.resolve('test/fixtures/fake-muse.mjs');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
let runs = 0;
const on = (mode: string, extra = {}): Host => ({ env: { PATH: process.env.PATH, FAKE_MODE: mode, ...extra }, home: box, shellPath: async () => '' });
type Kept = { status: string; message: string; partial: string; text: string; seen: string; notSent?: true };
async function go(mode: string, more: Partial<RunInput> = {}, extra = {}): Promise<Kept> {
  const seen = path.join(box, `seen-${++runs}`);
  const outcome = await run({ provider: muse, prompt: 'hello', file, timeoutSeconds: 60, graceMs: 300, host: on(mode, { FAKE_SEEN: seen, ...extra }), ...more });
  return { ...outcome, seen: existsSync(seen) ? readFileSync(seen, 'utf8') : '' } as unknown as Kept;
}
const gone = async (pid: number) => { for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); } catch { return true; } await wait(50); } return false; };

test('Muse: the question goes once, on standard input only, after the session has started', posixOnly, async () => {
  const prompt = '$(touch /tmp/pwned) `id` "; rm -rf ~ #\n--yolo\n{"id":2,"result":{}}\n\u{1F30A}\\';
  const { status, text, message, seen } = await go('echo', { prompt, model: 'made-up:model' });
  assert.equal(status, 'answered', message);
  const got = JSON.parse(text);
  assert.equal(got.prompt, prompt);
  assert.ok(!got.args.join(' ').includes('rm -rf') && got.args[got.args.indexOf('--model') + 1] === 'made-up:model');
  assert.deepEqual(got.folder, []);
  const sent = seen.trim().split('\n'), said = sent.slice(0, -1).map(line => JSON.parse(line));
  assert.deepEqual(said.map(it => it.method), ['initialize', 'initialized', 'session/start', 'turn/start']);
  assert.equal(sent.at(-1), '[closed]', 'It is closed only after the answer.');
  assert.equal(realpathSync(path.dirname(path.dirname(got.cwd))), realpathSync(tmpdir()));
  assert.equal(said[2].params.workspaceRoot, got.cwd);
  const ids = [said[2].params.commandId, said[2].params.sessionId, said[3].params.commandId];
  assert.equal(new Set(ids).size, 3);
  for (const it of ids) {
    assert.match(it, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(Math.abs(parseInt(it.replace('-', '').slice(0, 12), 16) - Date.now()) < 600_000);
  }
});

test('Muse: an answer in pieces is put together without its remarks, and nothing after the end is added', posixOnly, async () => {
  for (const mode of ['pieces', 'lingers']) assert.equal((await go(mode)).text, 'Half of it, and the rest.', mode);
  const { text, seen } = await go('talks-on');
  assert.equal(text, 'Whole.');
  assert.equal(seen.split('turn/start').length, 2, 'The question is sent once.');
});

test('Muse: only its own word for a whole answer counts', posixOnly, async () => {
  for (const [mode, status, message, partial] of [
    ['cut-off', 'failed', /ended before finishing/, 'Half of it'], ['too-long', 'failed', /length limit/, 'Half'], ['truncated', 'failed', /did not say that its answer is complete/, 'Half'],
    ['fails', 'failed', /Out of credit/, 'Half'], ['late-sign-out', 'signed-out', /muse login/, ''], ['signed-out', 'signed-out', /muse login/, ''],
    ['early-end', 'failed', /ended before finishing/, ''], ['refuses', 'failed', /did not get ready.*Too old/, ''],
  ] as const) {
    const outcome = await go(mode);
    assert.deepEqual([outcome.status, outcome.partial], [status, partial], mode);
    assert.match(outcome.message, message, mode);
    assert.ok(!outcome.message.includes('abc123secret'));
    if (['early-end', 'refuses', 'signed-out'].includes(mode)) assert.ok(!outcome.seen.includes('hello'), `${mode}: the question never left`);
  }
});

test('Muse: a tool that was used, or a request for permission, ends the run at once', posixOnly, async () => {
  for (const [mode, status, message] of [
    ['uses-tool', 'failed', /used a tool \(read_file\)/], ['searches', 'failed', /used a tool \(webSearch\)/],
    ['asks-permission', 'needs-you', /never gives it/], ['asks-back', 'needs-you', /never gives it/], ['asks-other', 'failed', /does not know/],
  ] as const) {
    const pids = path.join(box, mode);
    const outcome = await go(mode, {}, { FAKE_PIDS: pids });
    assert.equal(outcome.status, status, mode);
    assert.match(outcome.message, message);
    assert.ok(!/approval\/decide|userInput\/answer/.test(outcome.seen), 'nothing is allowed or answered');
    assert.ok(await gone(Number(readFileSync(pids, 'utf8'))), `${mode} still runs`);
  }
  assert.equal((await go('refused-tool')).text, 'Without it, then.');
});

test('Muse: Stop ends it, and before the session has started the question never leaves', posixOnly, async () => {
  for (const [mode, partial] of [['waits', 'so far'], ['silent', '']] as const) {
    const pids = path.join(box, `stop-${mode}`), control = new AbortController();
    const running = go(mode, { signal: control.signal, onEvent: event => { if (event.type === 'answer') control.abort(); } }, { FAKE_PIDS: pids });
    if (mode === 'silent') { while (!existsSync(pids)) await wait(20); await wait(200); control.abort(); }
    const outcome = await running;
    assert.deepEqual([outcome.status, outcome.partial], ['stopped', partial]);
    assert.ok(await gone(Number(readFileSync(pids, 'utf8'))));
    assert.equal(outcome.seen.includes('hello'), mode === 'waits');
  }
});

test('Muse: approval can be withdrawn between session/start and turn/start', posixOnly, async () => {
  for (const throws of [false, true]) {
    let checks = 0;
    const result = await go('echo', { stillAllowed: () => {
      if (++checks < 3) return;
      if (throws) throw new Error('private words');
      return 'Revoked.';
    } });
    assert.equal(checks, 3);
    assert.match(result.seen, /session\/start/);
    assert.doesNotMatch(result.seen, /turn\/start|hello/);
    assert.equal(result.notSent, true);
    assert.equal(result.status, 'failed');
    assert.doesNotMatch(result.message, /private words/);
  }
  const wrong = await go('wrong-session');
  assert.equal(wrong.status, 'failed');
  assert.doesNotMatch(wrong.seen, /turn\/start|hello/);
});

test('Muse: what its sign-in check and its list may say', posixOnly, async () => {
  const started = path.join(box, 'started');
  assert.equal((await check(muse, file, on('echo', { FAKE_STARTED: started }))).state, 'unknown');
  assert.equal(existsSync(started), false);
  const verified = await check(muse, file, on('echo'), {});
  assert.equal(verified.state, 'signed-in');
  assert.equal(verified.models?.length, 2);
  assert.equal((await check(muse, file, on('signed-out'), {})).state, 'signed-out');
  assert.deepEqual((await listModels(muse, file, on('echo'))).map(m => m.id), ['made-up-model', 'made-up-model-fast']);
  const read = (code: number | null, stdout: string, stderr = '') => muse.auth.read({ code, stdout, stderr });
  // What a subscription prints has not been seen, so it is not called signed in.
  for (const stdout of ['', '{}', 'null', '{"schemaVersion":1,"allowance":{"used":1},"reason":null}', '{"allowance":null,"reason":"other"}']) assert.equal(read(0, stdout), 'unknown', stdout);
  assert.equal(read(1, '', 'network error'), 'unknown');
  assert.equal(read(null, ''), 'unknown');
});

test('Muse lists only safe model IDs and never uses trailing text as a label', () => {
  const models = muse.models;
  assert.ok(models && 'args' in models);
  const key = 'AIza' + 'example'.repeat(5);
  const stdout = ['model-1', key, 'model-2 ' + key, 'model-\u202e3'].join('\n');
  assert.deepEqual(models.read({ code: 0, stdout, stderr: '' }), [{ id: 'model-1', name: 'model-1' }]);
});

test('Muse is started with its tools off, and never with a flag that skips permissions', () => {
  const args = muse.args({ timeoutSeconds: 60 }), all = args.join(' ');
  for (const it of ['--preset empty', '--disable-shell', '--disable-write', '--disable-request-user-input', '--no-session-log', '--contributor-mode off', 'hooks={}', 'tools.web_fetch.enabled=false', 'tools.web_search.mode="off"']) assert.ok(all.includes(it), it);
  assert.ok(!/yolo|disable-approval|disable-sandbox|trust-workspace/.test(all));
  assert.match(muse.limits, /could not confirm that MCP servers/);
});

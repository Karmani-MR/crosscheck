import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { claude } from '../src/providers/claude';
import { codex } from '../src/providers/codex';
import { perplexity } from '../src/providers/perplexity';
import type { Provider } from '../src/providers/types';
import { Leftovers, startedAt, type Entry } from '../src/runtime/leftovers';
import { childEnv, envFor, forgetShell, locate, readShell, type Host } from '../src/runtime/locate';
import { start } from '../src/runtime/process';
import { check, run, type RunInput } from '../src/runtime/run';
import { tidy } from '../src/runtime/text';

const box = mkdtempSync(path.join(tmpdir(), 'runner-test-'));
after(() => rmSync(box, { recursive: true, force: true }));
const fake = path.resolve('test/fixtures/fake-cli.mjs');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
// The stand-in tool is a script, which Windows cannot start directly, and some tests use /bin/sh.
const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX system' };
const there = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const alive = (pid: number) => {
  if (!there(pid)) return false;
  // An ended process its parent has not collected yet still accepts signals.
  const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
  // It may have been collected just before ps looked, which then says nothing.
  return state ? !state.startsWith('Z') : there(pid);
};
// A file is there a moment before what is in it.
const written = (file: string) => existsSync(file) && readFileSync(file, 'utf8') !== '';
const gone = async (pid: number) => { for (let i = 0; i < 40 && alive(pid); i++) await wait(50); return !alive(pid); };
const on = (mode: string, extra = {}): Host => ({ env: { PATH: process.env.PATH, FAKE_MODE: mode, ...extra }, home: box, shellPath: async () => '' });
const go = (mode: string, more: Partial<RunInput> = {}, extra = {}) =>
  run({ provider: codex, prompt: 'hello', file: fake, timeoutSeconds: 20, graceMs: 150, host: on(mode, extra), ...more });

test('Prompt text reaches the tool untouched and never appears as an argument', posixOnly, async () => {
  const prompt = '$(touch /tmp/pwned) `id` "; rm -rf ~ #\n--dangerously-bypass-approvals-and-sandbox\n%PATH% \u{1F30A}\\';
  const result = await go('echo', { prompt });
  assert.equal(result.status, 'answered');
  const seen = JSON.parse((result as { text: string }).text);
  assert.equal(seen.prompt, prompt);
  assert.ok(!seen.args.join(' ').includes('rm -rf'));
  assert.equal(seen.args.at(-1), '-');
  assert.ok(!existsSync('/tmp/pwned'));
});

test('Tools without a format of their own get exactly the bytes of the question, and an empty folder', posixOnly, async () => {
  const prompt = ' \n{"a":1}\r\n\ttabs, \u{1F30A} caf\u00e9 \u2028 \\ "quotes"\n\n';
  for (const provider of [perplexity, codex, claude]) {
    assert.deepEqual([provider.input, provider.files, provider.identityArgs], [undefined, undefined, undefined], provider.id);
    const seen = path.join(box, `bytes-${provider.id}`);
    await go('bytes', { provider, prompt }, { FAKE_PIDS: seen });
    assert.ok(readFileSync(seen).equals(Buffer.from(prompt)), provider.id);
  }
});

test('Perplexity with context goes only to the signed-in executable, whether selected or found on PATH', posixOnly, async () => {
  const tool = path.resolve('test/fixtures/fake-tool.mjs');
  const first = path.join(box, 'first'), second = path.join(box, 'second'), log = path.join(box, 'asked-path');
  mkdirSync(first); mkdirSync(second);
  const link = path.join(first, 'perplexity'), other = path.join(second, 'perplexity');
  symlinkSync(tool, link);
  symlinkSync(fake, other);
  const host = (dir: string): Host => on('echo', { PATH: [dir, process.env.PATH].join(path.delimiter), FAKE_TOOL_LOG: log, FAKE_ASKED: log });
  const expectedFile = realpathSync.native(tool);
  const runBound = (more: Partial<RunInput>) => run({ provider: perplexity, prompt: 'example', timeoutSeconds: 10, host: host(first), expectedFile, ...more });
  for (const file of ['', link]) {
    const health = await check(perplexity, file, host(first));
    assert.equal(health.state, 'signed-in');
    assert.equal(health.resolvedFile, expectedFile);
  }
  const mismatch = await check(perplexity, '', host(second));
  assert.ok(!('resolvedFile' in mismatch));
  for (const change of [{ host: host(second) }, { file: other }, { expectedFile: '' }, { file: path.join(box, 'missing') }]) {
    const outcome = await runBound(change);
    assert.ok(outcome.status === 'failed' && outcome.notSent);
    assert.doesNotMatch(outcome.message, /example|asked-path/);
    assert.ok(!existsSync(log));
  }
  // Change the symlink after sign-in, in the last permission check.
  const late = await runBound({ stillAllowed: () => {
    const replacement = path.join(first, 'replacement');
    symlinkSync(fake, replacement);
    renameSync(replacement, link);
    return undefined;
  } });
  assert.ok(late.status === 'failed' && late.notSent);
  assert.ok(!existsSync(log));
  assert.equal((await runBound({ file: tool })).status, 'answered');
  assert.equal(JSON.parse(readFileSync(log, 'utf8')).prompt, 'example');
});

test('A model name cannot smuggle in another flag', posixOnly, async () => {
  for (const model of ['--dangerously-bypass-approvals-and-sandbox', 'a b', '-c', 'x;y']) {
    assert.equal((await go('echo', { model })).status, 'failed');
  }
  assert.equal((await go('echo', { model: 'gpt-5.1/codex:mini' })).status, 'answered');
});

test('Only a non-empty answer with an end signal counts as answered', posixOnly, async () => {
  for (const mode of ['no-end', 'empty', 'crash']) assert.equal((await go(mode)).status, 'failed', mode);
  const crash = await go('crash') as { message: string; partial: string };
  assert.equal(crash.partial, 'part');
  assert.match(crash.message, /exit 7/);
  assert.ok(!crash.message.includes('abc123secret'));
  for (const mode of ['reconnect', 'garbage', 'no-read', 'lingers']) assert.equal((await go(mode)).status, 'answered', mode);
});

test('Characters split across chunks survive', posixOnly, async () => {
  const result = await go('split') as { text: string };
  assert.equal(result.text, 'café 🌊 été');
});

test('A finished answer does not wait for the temporary folder to be removed', posixOnly, async () => {
  const { rm } = promises;
  promises.rm = () => new Promise(() => {});
  syncBuiltinESMExports();
  try { assert.equal(await Promise.race([go('echo').then(r => r.status), wait(5000).then(() => 'still waiting')]), 'answered'); }
  finally { promises.rm = rm; syncBuiltinESMExports(); }
});

test('Stop and timeout also end a tool that ignores signals, with its helper', posixOnly, async () => {
  for (const how of ['stop', 'timeout'] as const) {
    const pids = path.join(box, how);
    const control = new AbortController();
    const running = go('stubborn', { signal: control.signal, timeoutSeconds: how === 'stop' ? 20 : 1 }, { FAKE_PIDS: pids });
    for (let i = 0; i < 60 && !written(pids); i++) await wait(50);
    if (how === 'stop') { await wait(200); control.abort(); }
    const result = await running as { status: string; partial: string };
    assert.equal(result.status, how === 'stop' ? 'stopped' : 'timed-out');
    assert.equal(result.partial, 'so far');
    for (const pid of readFileSync(pids, 'utf8').split(' ').map(Number)) assert.ok(await gone(pid), `${how} left ${pid} running`);
  }
});

test('Endless output is cut off, and a run aborted beforehand never starts', posixOnly, async () => {
  assert.match((await go('flood') as { message: string }).message, /more output/);
  const control = new AbortController();
  control.abort();
  assert.equal((await go('echo', { signal: control.signal })).status, 'stopped');
});

test('Many short lines are cut off too, and many blocks do not take ever longer', posixOnly, async () => {
  const cut = await go('lines') as { status: string; message: string; partial: string };
  assert.deepEqual([cut.status, cut.partial], ['failed', 'so far']);
  assert.match(cut.message, /more output/);
  const { text } = await go('blocks', { provider: perplexity }) as { text: string };
  assert.equal(text.split('\n\n').length, 12000);
  // Reading them must leave the rest of the app room to work.
  const parse = perplexity.parser(), started = performance.now();
  for (let i = 0; i < 12000; i++) parse(JSON.stringify({ type: 'item.updated', item: { id: `b${i}`, kind: 'answer_markdown', markdown: 'words '.repeat(5) } }));
  assert.ok(performance.now() - started < 1000);
});

test('An answer that is too long to keep is cut, and does not count as answered', posixOnly, async () => {
  const long = await go('long') as { status: string; message: string; partial: string };
  assert.deepEqual([long.status, long.partial.length], ['failed', 512 * 1024]);
  assert.match(long.message, /more output/);
});

test('What a tool says after its answer does not replace it', posixOnly, async () => {
  assert.equal((await go('afterthought', { provider: claude }) as { text: string }).text, 'The answer');
});

test('Stop also ends the sign-in check and the wait for the login shell', posixOnly, async () => {
  const pids = path.join(box, 'sign-in'), control = new AbortController();
  const checking = go('slow-sign-in', { signal: control.signal }, { FAKE_PIDS: pids });
  for (let i = 0; i < 100 && !written(pids); i++) await wait(50);
  const pressed = Date.now();
  control.abort();
  assert.equal((await checking).status, 'stopped');
  assert.ok(Date.now() - pressed < 2000);
  assert.ok(await gone(Number(readFileSync(pids, 'utf8'))));
  const other = new AbortController();
  const looking = go('echo', { signal: other.signal, host: { ...on('echo'), shellPath: () => new Promise(() => {}) } });
  await wait(200);
  other.abort();
  assert.equal(await Promise.race([looking.then(r => r.status), wait(2000)]), 'stopped');
});

test('What may no longer be sent once the sign-in was checked never reaches the tool', posixOnly, async () => {
  const pids = path.join(box, 'sign-in-2'), asked = path.join(box, 'asked');
  let why: string | undefined, calls = 0;
  const running = go('slow-sign-in', { stillAllowed: () => { calls++; return why; } }, { FAKE_PIDS: pids, FAKE_ASKED: asked, FAKE_SIGN_IN_MS: '1500' });
  for (let i = 0; i < 100 && !written(pids); i++) await wait(50);
  assert.equal(calls, 0, 'not asked too early');
  why = 'Codex may not get notes any more.';
  assert.deepEqual(await running, { status: 'failed', message: why, notSent: true, partial: '', mayStillBeRunning: false });
  assert.equal(calls, 1);
  assert.ok(!existsSync(asked), 'the tool was never asked');

  const broken = await go('echo', { stillAllowed: () => { throw new Error('secret text'); } }, { FAKE_ASKED: asked }) as { notSent?: true; message: string };
  assert.ok(broken.notSent, 'if it cannot be told, nothing is sent');
  assert.ok(!broken.message.includes('secret text'));
  assert.ok(!existsSync(asked));
  assert.equal((await go('echo', { stillAllowed: () => undefined }, { FAKE_ASKED: asked })).status, 'answered');
  assert.ok(existsSync(asked));
});

test('Missing, wrong and signed-out tools are told apart', posixOnly, async () => {
  const absent = { ...codex, binaries: ['no-such-tool-here'] };
  assert.equal((await check(absent, '', on('echo'))).state, 'missing');
  assert.equal((await check(codex, '/nope/codex', on('echo'))).state, 'bad-setting');
  assert.equal((await check(codex, box, on('echo'))).state, 'bad-setting');
  assert.equal((await check(codex, fake, on('signed-out'))).state, 'signed-out');
  assert.equal((await check(codex, fake, on('echo'))).state, 'signed-in');
  const started = Date.now();
  const out = await go('signed-out') as { status: string; message: string };
  assert.equal(out.status, 'signed-out');
  assert.match(out.message, /codex login/);
  assert.ok(Date.now() - started < 3000);
});

test('Finds a tool through a symlink, a common folder, only the login shell, or a Mac app', posixOnly, async () => {
  const home = path.join(box, 'home dir');
  mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  const tool = { name: 'Tool', binaries: ['some-tool'], macApp: 'Some.app/Contents/bin' };
  const bare: Host = { env: { PATH: '/usr/bin:/bin' }, home, shellPath: async () => '' };
  assert.equal((await locate(tool, '', bare)).found, false);
  const odd = path.join(box, 'odd'), inApp = path.join(home, 'Applications/Some.app/Contents/bin');
  for (const folder of [odd, inApp]) {
    mkdirSync(folder, { recursive: true });
    copyFileSync(fake, path.join(folder, 'some-tool')); chmodSync(path.join(folder, 'some-tool'), 0o755);
  }
  assert.deepEqual(await locate(tool, '', bare), { found: true, file: path.join(inApp, 'some-tool'), from: 'app' });
  assert.deepEqual(await locate(tool, '', { ...bare, shellPath: async () => odd }), { found: true, file: path.join(odd, 'some-tool'), from: 'login shell' });
  symlinkSync(path.join(odd, 'some-tool'), path.join(home, '.local/bin/some-tool'));
  assert.equal((await locate(tool, '', bare) as { from: string }).from, 'common folder');
  assert.equal((await locate(tool, '~/.local/bin/some-tool', bare) as { from: string }).from, 'setting');
});

test('The login shell is read past noisy startup files and a hanging one is abandoned', posixOnly, async () => {
  const shell = path.join(box, 'noisy');
  writeFileSync(shell, '#!/bin/sh\necho welcome; PATH=/special/bin; eval "$2"\n'); chmodSync(shell, 0o755);
  assert.equal(await readShell('PATH', { SHELL: shell }, box), '/special/bin');
  writeFileSync(shell, '#!/bin/sh\n/bin/sleep 60\n');
  const started = Date.now();
  assert.equal(await readShell('PATH', { SHELL: shell }, box), '');
  const took = Date.now() - started;
  assert.ok(took >= 4900 && took < 7000, `waited ${took} ms`);
});

// macOS has zsh, tcsh and csh. fish is there only when it was installed.
for (const name of ['bash', 'zsh', 'fish', 'tcsh', 'csh']) {
  const shell = (process.env.PATH ?? '').split(path.delimiter).map(folder => path.join(folder, name)).find(file => existsSync(file));
  test(`The whole PATH is read from ${name}`, { skip: posixOnly.skip || (!shell && 'not installed') }, async () => {
    const home = path.join(box, name);
    mkdirSync(path.join(home, '.config/fish'), { recursive: true });
    for (const file of ['.profile', '.zshenv']) writeFileSync(path.join(home, file), 'export PATH="$PATH:/special one:/special/two"\n');
    writeFileSync(path.join(home, '.cshrc'), 'setenv PATH "${PATH}:/special one:/special/two"\n');
    writeFileSync(path.join(home, '.config/fish/config.fish'), "echo welcome\nset -gx PATH $PATH '/special one' /special/two\n");
    const found = await readShell('PATH', { SHELL: shell, HOME: home, PATH: '/usr/bin:/bin' }, home);
    assert.match(found, /^(?=.*\/usr\/bin(:|$)).*:\/special one:\/special\/two$/);
  });
}

test('The login shell is asked once, and only for a script or a tool that is nowhere else', posixOnly, async () => {
  let asked = 0;
  const on: Host = { env: { PATH: '/usr/bin:/bin' }, home: box, shellPath: async () => { asked++; return '/special/bin'; } };
  const script = path.join(box, 'a-script');
  writeFileSync(script, '#!/usr/bin/env node\n'); chmodSync(script, 0o755);
  assert.equal((await locate({ name: 'env', binaries: ['env'] }, '', on)).found, true);
  assert.doesNotMatch((await envFor(process.execPath, on)).PATH!, /special/);
  assert.equal(asked, 0);
  assert.match((await envFor(script, on)).PATH!, /special/);
  assert.equal(asked, 1);
  const shell = path.join(box, 'counted'), count = path.join(box, 'count'), before = process.env.SHELL;
  writeFileSync(shell, `#!/bin/sh\necho x >>'${count}'; eval "$2"\n`); chmodSync(shell, 0o755);
  process.env.SHELL = shell;
  try {
    forgetShell();
    await Promise.all([envFor(script), envFor(script)]); await envFor(script);
    assert.equal(readFileSync(count, 'utf8'), 'x\n');
  } finally { process.env.SHELL = before; forgetShell(); }
});

test('Obsidian internals are not passed to the tool', () => {
  const env = childEnv({ ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', PATH: '/a', LANG: 'C' }, ['/b']);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.PATH, ['/b', '/a'].join(path.delimiter));
});

test('Work left by a crash is stopped, but a reused process number is not', posixOnly, async () => {
  let saved: Entry[] = [];
  const leftovers = new Leftovers({ load: () => saved, save: entries => { saved = entries; } });
  const [left, other] = [0, 1].map(() => start(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], process.env, box));
  leftovers.add(left!.pid!);
  saved.push({ pid: other!.pid!, started: Date.now() - 60000 });
  assert.equal(await leftovers.clean(), 1);
  assert.ok(await gone(left!.pid!));
  assert.ok(alive(other!.pid!));
  assert.deepEqual(saved, []);
  other!.kill('SIGKILL');
  assert.ok(Number.isNaN(await startedAt(99999999)));
});

test('Cloud work that was not confirmed stopped is reported as possibly running', posixOnly, async () => {
  const cloud: Provider = { ...codex, runsIn: 'cloud' };
  const control = new AbortController();
  const running = go('stubborn', { provider: cloud, signal: control.signal }, { FAKE_PIDS: path.join(box, 'cloud') });
  await wait(1200); control.abort();
  assert.equal((await running as { mayStillBeRunning: boolean }).mayStillBeRunning, true);
});

test('Only Perplexity itself can say that online work has ended', posixOnly, async () => {
  const pids = path.join(box, 'early'), control = new AbortController();
  const running = go('silent', { provider: perplexity, signal: control.signal }, { FAKE_PIDS: pids });
  for (let i = 0; i < 100 && !written(pids); i++) await wait(50);
  control.abort();
  const early = await running as { status: string; message: string; mayStillBeRunning: boolean };
  assert.deepEqual([early.status, early.mayStillBeRunning], ['stopped', true]);
  assert.ok(!/stopped this/.test(early.message));
  assert.equal((await go('offline', { provider: perplexity }) as { mayStillBeRunning: boolean }).mayStillBeRunning, true);
});

test('No signal is sent once the tool has exited', posixOnly, async () => {
  const kill = process.kill, late: unknown[] = [];
  assert.equal((await go('no-newline')).status, 'answered');
  process.kill = ((pid: number, signal: string) => { late.push([pid, signal]); return true; }) as typeof process.kill;
  try { await wait(500); } finally { process.kill = kill; }
  assert.deepEqual(late, []);
});

test('Output in the wrong shape and remarks without an answer are failures, not crashes', posixOnly, async () => {
  assert.equal((await go('odd-claude', { provider: claude })).status, 'failed');
  const remark = await go('remark') as { status: string; partial: string };
  assert.deepEqual([remark.status, remark.partial], ['failed', '']);
});

test('Another program is never shown as signed in', posixOnly, async () => {
  const other = path.join(box, 'other');
  writeFileSync(other, '#!/bin/sh\nexit 0\n'); chmodSync(other, 0o755);
  for (const provider of [codex, claude, perplexity]) assert.equal((await check(provider, other, on('echo'))).state, 'unknown', provider.name);
});

test('The process is on record before it can have read the question', posixOnly, async () => {
  let saved: Entry[] = [];
  const pids = path.join(box, 'recorded');
  const leftovers = new Leftovers({ load: () => saved, save: entries => { saved = entries; } });
  // Written at once: a crash right after the start must not find the list empty.
  void leftovers.add(process.pid);
  assert.equal(saved.length, 1);
  saved = [];
  const running = go('silent', { leftovers }, { FAKE_PIDS: pids });
  while (!saved.length) await new Promise(r => setImmediate(r));
  assert.ok(!existsSync(pids));
  // As after a crash, when only the record is left.
  assert.equal(await leftovers.clean(), 1);
  assert.equal((await running).status, 'failed');
});

test('Error text is stripped of keys, and working folders are removed', posixOnly, async () => {
  assert.equal(tidy('\u001b[31mBearer abcdef123 in /home/x/a sk-abcdefghijk', '/home/x'), 'Bearer [hidden] in ~/a [hidden]');
  // Made up, in the shape of Google's keys and sign-in tokens.
  assert.equal(tidy('key AIzaMadeUp_0123456789-abcdefghijklmnopqr and ya29.made-up_0123.abc, 400'), 'key [hidden] and [hidden], 400');
  for (const home of ['', '/']) assert.equal(tidy('/usr/bin/codex failed', home), '/usr/bin/codex failed');
  const own = mkdtempSync(path.join(box, 'tmp-')), before = process.env.TMPDIR;
  process.env.TMPDIR = own;
  try {
    await go('echo');
    assert.deepEqual(readdirSync(own), []);
    // After a crash the next start removes the folder, and only that kind of folder.
    for (const name of ['crosscheck-run-a', 'mine']) mkdirSync(path.join(own, name));
    let saved: Entry[] = ['crosscheck-run-a', 'mine', '..'].map(name => ({ pid: 0, started: 0, folder: path.join(own, name) }));
    await new Leftovers({ load: () => saved, save: entries => { saved = entries; } }).clean();
    assert.deepEqual(readdirSync(own), ['mine']);
  } finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; }
});

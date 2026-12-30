// The file that takes a tool's output: nothing Obsidian drops may be missing from an answer, and nothing may stay behind.
import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, type TestContext } from 'node:test';
import { claude } from '../src/providers/claude';
import { codex } from '../src/providers/codex';
import { ownAi } from '../src/providers/own';
import { perplexity } from '../src/providers/perplexity';
import type { Outcome } from '../src/providers/types';
import { crashFile } from '../src/app/crash-file';
import { Leftovers, type Entry } from '../src/runtime/leftovers';
import { exec, isGone, stopAllNow } from '../src/runtime/process';
import { run, type RunInput } from '../src/runtime/run';

const box = mkdtempSync(path.join(tmpdir(), 'run-file-test-'));
after(() => rmSync(box, { recursive: true, force: true }));
// Only this file's runs make their folders here.
const temporary = path.join(box, 'tmp');
mkdirSync(temporary);
process.env.TMPDIR = temporary;
const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX system' };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await wait(50); assert.ok(test()); };
const alive = (pid: number) => /^\s*[^Z\s]/.test(spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout);
const folders = () => readdirSync(temporary).filter(name => name.startsWith('crosscheck-run-'));
const go = (mode: string, more: Partial<RunInput> = {}, extra = {}) => run({
  provider: codex, prompt: 'hello', file: path.resolve('test/fixtures/fake-cli.mjs'), timeoutSeconds: 20, graceMs: 150,
  host: { env: { PATH: process.env.PATH, FAKE_MODE: mode, ...extra }, home: box, shellPath: async () => '' }, ...more,
});
const mine = (...args: string[]) => ownAi('own-00000001', { kind: 'program', name: 'Mine', file: path.resolve('test/fixtures/fake-program.mjs'), args });
const text = (outcome: Outcome) => { assert.equal(outcome.status, 'answered', JSON.stringify(outcome).slice(0, 300)); return (outcome as { text: string }).text; };

/** Drops events of the programs that start, as Electron can when an Obsidian window closes (electron/electron#52964). The sign-in check keeps its own. */
function drop(t: TestContext, lost: 'output' | string[]) {
  const { spawn } = childProcess;
  childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
    const child = spawn(...args), { stdout } = child, emit = child.emit.bind(child);
    if ((args[1] as string[])[1] === 'status') return child;
    if (lost !== 'output') child.emit = ((name: string, ...rest: unknown[]) => !lost.includes(name) && emit(name, ...rest)) as typeof child.emit;
    else if (stdout) {
      const say = stdout.emit.bind(stdout);
      let n = 0;
      stdout.emit = ((name: string, ...rest: unknown[]) => !(name === 'data' && ++n % 3 === 2) && say(name, ...rest)) as typeof stdout.emit;
    }
    return child;
  }) as typeof spawn;
  syncBuiltinESMExports();
  const stop = () => { childProcess.spawn = spawn; syncBuiltinESMExports(); };
  t.after(stop);
  return stop;
}

/** Holds back the news that a program ended. */
function late(t: TestContext, ms: number) {
  const { spawn } = childProcess, news = { told: false };
  childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
    const child = spawn(...args), emit = child.emit.bind(child);
    news.told = false;
    child.emit = ((name: string, ...rest: unknown[]) => {
      if (name !== 'exit' && name !== 'close') return emit(name, ...rest);
      setTimeout(() => { news.told = true; emit(name, ...rest); }, ms);
      return true;
    }) as typeof child.emit;
    return child;
  }) as typeof spawn;
  syncBuiltinESMExports();
  t.after(() => { childProcess.spawn = spawn; syncBuiltinESMExports(); });
  return news;
}

/** Every number that got a signal during `work`, and whether its program had ended before. */
async function signals(work: () => unknown) {
  const { kill } = process, sent: { pid: number; gone: boolean }[] = [];
  process.kill = ((pid, signal) => { if (signal !== 0) sent.push({ pid, gone: isGone(Math.abs(pid)) }); return kill(pid, signal); }) as typeof kill;
  try { await work(); } finally { process.kill = kill; }
  return sent;
}

test('No piece of an answer can get lost on its way through Obsidian', posixOnly, async t => {
  drop(t, 'output');
  const words = Array.from({ length: 40 }, (_, i) => `Kayak ${i}.`);
  assert.equal(text(await go('pieces', { provider: perplexity })), words.join('\n\n'));
  assert.equal(text(await go('grows', { provider: perplexity })), words.join(' '));
  assert.equal(text(await go('one line')), Array.from({ length: 40000 }, (_, i) => `kayak${i}`).join(' '));
});

test('A long question arrives whole, without waiting for Obsidian', posixOnly, async t => {
  const { spawn } = childProcess, prompt = 'Kayak 🌊 '.repeat(20000);
  let piped = true;
  childProcess.spawn = ((...args: Parameters<typeof spawn>) => { const child = spawn(...args); if ((args[1] as string[])[1] !== 'status') piped = !!child.stdin; return child; }) as typeof spawn;
  syncBuiltinESMExports();
  t.after(() => { childProcess.spawn = spawn; syncBuiltinESMExports(); });
  assert.equal(JSON.parse(text(await go('echo', { prompt }))).prompt, prompt);
  assert.equal(piped, false);
});

test('A run ends when its program has, also if Obsidian never hears of it', posixOnly, async t => {
  drop(t, ['exit', 'close']);
  const quick = async (outcome: Promise<Outcome>) => { const got = await Promise.race([outcome, wait(5000)]); assert.ok(got, 'still waiting'); return got as Exclude<Outcome, { status: 'answered' }>; };
  // Its own closing event says that the answer is whole.
  assert.equal(text(await quick(go('no-newline'))), 'Yes');
  const cut = await quick(go('no-end'));
  assert.deepEqual([cut.status, cut.partial], ['failed', 'half an ans']);
  assert.match(cut.message, /before finishing its answer/);
  // Only how it ended could say that for an added program.
  const own = await quick(go('', { provider: mine('big', '5') }));
  assert.deepEqual([own.status, own.partial], ['failed', 'ééééé']);
  assert.match(own.message, /may be incomplete\.$/);
  assert.deepEqual(folders(), []);
});

test('A normal answer carries no mark, from every kind of tool', posixOnly, async () => {
  for (const [mode, provider] of [['no-newline', codex], ['grows', perplexity], ['afterthought', claude], ['', mine('big', '5')]] as const) {
    const outcome = await go(mode, { provider });
    assert.ok(text(outcome));
    assert.ok(!('doubt' in outcome) && !('message' in outcome), provider.name);
  }
});

test('A file that can not be read to its end is not a whole answer, and one bad moment does not matter', posixOnly, async t => {
  const { readSync } = fs;
  const failing = (test: () => boolean) => { fs.readSync = ((...args: Parameters<typeof readSync>) => { if (test()) throw new Error('EIO'); return readSync(...args); }) as typeof readSync; syncBuiltinESMExports(); };
  t.after(() => { fs.readSync = readSync; syncBuiltinESMExports(); });
  let seen = 0;
  failing(() => ++seen === 2);
  assert.match(text(await go('grows', { provider: perplexity })), /Kayak 39\.$/);
  let heard = false;
  fs.readSync = ((...args: Parameters<typeof readSync>) => (args as unknown[])[4] ? 0 : readSync(args[0], args[1], 0, 3, 0)) as typeof readSync;
  syncBuiltinESMExports();
  assert.match((await go('', { provider: mine('big', '5') }) as { message: string }).message, /could not be read to its end/);
  for (const provider of [perplexity, mine('slow')]) {
    heard = provider !== perplexity;
    failing(() => heard);
    const outcome = await go('grows', { provider, timeoutSeconds: 1, onEvent: event => { heard ||= event.type === 'end'; } }) as { status: string; message: string; partial: string };
    assert.notEqual(outcome.status, 'answered');
    if (provider === perplexity) { assert.match(outcome.message, /may be incomplete\.$/); assert.match(outcome.partial, /Kayak 39\.$/); }
  }
});

test('A lot of output at the end is read in steps, so that Obsidian can go on', posixOnly, async t => {
  const { readSync } = fs;
  let turn = 0, most = 0;
  fs.readSync = ((...args: Parameters<typeof readSync>) => { const n = readSync(...args); most = Math.max(most, turn += n); return n; }) as typeof readSync;
  syncBuiltinESMExports();
  const next = setInterval(() => { turn = 0; }, 0);
  t.after(() => { clearInterval(next); fs.readSync = readSync; syncBuiltinESMExports(); });
  assert.equal(text(await go('much')), 'Yes');
  assert.ok(most < 4 * 1024 * 1024, `${most} bytes at once`);
});

test('A character that arrives in two looks at the file stays whole', posixOnly, async () => {
  assert.equal(text(await go('pause')), 'Boat 🌊 ready');
});

test('What was printed is private, out of reach of the tool, and gone after every ending', posixOnly, async () => {
  for (const how of ['stop', 'time limit', 'killed'] as const) {
    const pids = path.join(box, how), control = new AbortController();
    const running = go('half', { signal: control.signal, timeoutSeconds: how === 'time limit' ? 1.5 : 20 }, { FAKE_PIDS: pids });
    await until(() => existsSync(pids) && readFileSync(pids, 'utf8') !== '');
    const [folder] = folders(), inside = path.join(temporary, folder!);
    assert.deepEqual(['.', 'question', 'answer'].map(name => statSync(path.join(inside, name)).mode & 0o777), [0o700, 0o600, 0o600]);
    assert.deepEqual(readdirSync(path.join(inside, 'work')), []);
    await wait(300);
    if (how === 'stop') control.abort();
    if (how === 'killed') process.kill(Number(readFileSync(pids, 'utf8')), 'SIGKILL');
    const outcome = await running as { status: string; partial: string };
    assert.deepEqual([outcome.status, outcome.partial], [{ stop: 'stopped', 'time limit': 'timed-out', killed: 'failed' }[how], 'so far']);
    assert.deepEqual(folders(), [], how);
  }
  for (const mode of ['no-newline', 'no-end', 'crash', 'long', 'lines', 'lingers']) { await go(mode); assert.deepEqual(folders(), [], mode); }
});

test('After a crash the next start removes the file, and never one of another open vault', posixOnly, async () => {
  // Windows only takes this ending.
  const tool = path.join(box, 'codex.exe');
  symlinkSync(path.resolve('test/fixtures/fake-cli.mjs'), tool);
  const pids = path.join(box, 'other'), control = new AbortController();
  const other = go('half', { signal: control.signal, leftovers: new Leftovers(crashFile('crosscheck', '/other')) }, { FAKE_PIDS: pids });
  await until(() => existsSync(pids) && readFileSync(pids, 'utf8') !== '');
  const open = folders();
  assert.equal(open.length, 1);
  for (const [system, when] of [['linux', 'before'], ['linux', 'after'], ['win32', 'before'], ['win32', 'after']] as const) {
    const left = path.join(box, `${system} ${when}`);
    const { signal } = spawnSync(process.execPath, ['--import', 'tsx', 'test/fixtures/crash.mts', '/mine', tool, system, when], { env: { ...process.env, FAKE_MODE: 'half', FAKE_PIDS: left }, stdio: 'ignore', timeout: 30000 });
    assert.equal(signal, 'SIGKILL');
    assert.equal(folders().length, 2, `${system} ${when}: the crash left its folder`);
    const pid = when === 'after' ? (await until(() => existsSync(left) && readFileSync(left, 'utf8') !== ''), Number(readFileSync(left, 'utf8'))) : 0;
    const stopped = await new Leftovers(crashFile('crosscheck', '/mine')).clean();
    assert.deepEqual(folders(), open, `${system} ${when}`);
    // On Windows nothing is stopped, because nothing can tell whether the number still means this program.
    assert.equal(stopped, system === 'linux' && when === 'after' ? 1 : 0);
    if (pid) { if (system === 'win32') { assert.ok(alive(pid)); process.kill(pid, 'SIGKILL'); } else await until(() => !alive(pid)); }
  }
  assert.ok(alive(Number(readFileSync(pids, 'utf8'))));
  control.abort();
  assert.equal((await other).status, 'stopped');
  assert.deepEqual(folders(), []);
});

test('A refusal right before the start starts nothing and leaves no file with the question', posixOnly, async t => {
  const { rmSync } = fs, { spawn } = childProcess, prompt = 'Private kayak 🌊';
  const kept: Entry[][] = [[]], leftovers = new Leftovers({ load: () => kept.at(-1)!, save: entries => { kept.push(entries); } });
  let started = 0, later = false, waited = false;
  childProcess.spawn = ((...args: Parameters<typeof spawn>) => { if ((args[1] as string[])[1] !== 'status') { started++; waited = later; } return spawn(...args); }) as typeof spawn;
  syncBuiltinESMExports();
  t.after(() => { childProcess.spawn = spawn; fs.rmSync = rmSync; syncBuiltinESMExports(); });
  /** The question is already in its file when this is asked. */
  const check = (answer: () => string | undefined) => () => {
    assert.deepEqual(folders().map(name => readFileSync(path.join(temporary, name, 'question'), 'utf8')), [prompt]);
    later = false;
    queueMicrotask(() => { later = true; });
    return answer();
  };
  const no = () => 'A note was changed.', broken = () => { throw new Error(prompt); };
  for (const provider of [codex, perplexity, mine('ask')]) for (const answer of [no, broken]) {
    const outcome = await go('echo', { provider, prompt, leftovers, schema: {}, stillAllowed: check(answer) }) as { status: string; notSent?: true; message: string };
    assert.deepEqual([outcome.status, outcome.notSent, started], ['failed', true, 0], provider.name);
    // A failed look at the file, above, would also end up as a refusal, but not with this text.
    assert.match(outcome.message, answer === no ? /^A note was changed\.$/ : /^Crosscheck could not check /);
    assert.deepEqual([folders(), kept.at(-1)], [[], []], provider.name);
  }
  // If it can't be removed at that moment, the next start does it.
  fs.rmSync = () => { throw new Error('EBUSY'); };
  syncBuiltinESMExports();
  await go('echo', { prompt, leftovers, stillAllowed: check(no) });
  fs.rmSync = rmSync;
  syncBuiltinESMExports();
  assert.deepEqual([folders().length, kept.at(-1)!.length, started], [1, 1, 0]);
  await leftovers.clean();
  assert.deepEqual([folders(), kept.at(-1)], [[], []]);
  // Allowed: the program starts before anything else can happen.
  assert.equal(JSON.parse(text(await go('echo', { prompt, leftovers, stillAllowed: check(() => undefined) }))).prompt, prompt);
  assert.deepEqual([started, waited, folders(), kept.at(-1)], [1, false, [], []]);
});

test('A slow disk only makes it slower: every look uses what it read', posixOnly, async t => {
  const news = late(t, 300), { readSync } = fs, still = new Int32Array(new SharedArrayBuffer(4));
  let looks: { at: number; told: boolean }[] = [];
  fs.readSync = ((...args: Parameters<typeof readSync>) => {
    const n = readSync(...args);
    // Only the output is read in pieces of this size.
    if (n && (args[1] as Buffer).length === 64 * 1024) { looks.push({ at: (args as unknown[])[4] as number, told: news.told }); Atomics.wait(still, 0, 0, 60); }
    return n;
  }) as typeof readSync;
  syncBuiltinESMExports();
  t.after(() => { fs.readSync = readSync; syncBuiltinESMExports(); });
  const words = Array.from({ length: 40 }, (_, i) => `Kayak ${i}.`).join(' '), line = Array.from({ length: 40000 }, (_, i) => `kayak${i}`).join(' ');
  for (const [mode, provider, whole] of [
    ['no-newline', codex, 'Yes'], ['grows', perplexity, words], ['one line', codex, line], ['', mine('big', '5'), 'é'.repeat(5)], ['', mine('big', '400000'), 'é'.repeat(400000)],
  ] as const) {
    looks = [];
    const outcome = await Promise.race([go(mode, { provider }), wait(15000)]);
    assert.ok(outcome, `${mode} never ended`);
    assert.ok(text(outcome as Outcome) === whole, `${mode || provider.name} is not whole`);
    assert.equal(new Set(looks.map(l => l.at)).size, looks.length, 'read twice');
    // The long ones are read in part while the tool counts as running, and in part after that.
    assert.ok(looks.some(l => !l.told));
    if (whole.length > 100000) assert.ok(looks.some(l => l.told), `${looks.length} looks`);
  }
});

test('News that comes late stops nothing: the number may be another program\'s by then', posixOnly, async t => {
  late(t, 1500);
  let code: number | null = null;
  const sent = await signals(async () => {
    code = (await exec('/bin/sh', ['-c', 'exit 3'], {}, box, 5000)).code;
    // This one is over for Crosscheck before the news comes.
    text(await go('lingers'));
    await wait(2000);
  });
  assert.equal(code, 3);
  assert.ok(sent.some(s => !s.gone), 'the one that lingers is stopped');
  assert.deepEqual(sent.filter(s => s.gone), []);
});

test('Helpers of a program that has just ended are still stopped', posixOnly, async t => {
  const note = path.join(box, 'helper'), script = ['-c', `sleep 60 >/dev/null 2>&1 & echo $! >'${note}'; echo hi`];
  const mineToo = ownAi('own-00000001', { kind: 'program', name: 'Mine', file: '/bin/sh', args: script });
  for (const lost of [[], ['exit'], ['close'], ['exit', 'close']]) {
    const stop = drop(t, lost);
    for (const [who, work] of [['check', () => exec('/bin/sh', script, { PATH: process.env.PATH }, box, 700)], ['run', () => go('', { provider: mineToo, file: '/bin/sh' })]] as const) {
      // A check hears of its end only by one of the two.
      if (who === 'check' && lost.length === 2) continue;
      await work();
      const helper = Number(readFileSync(note, 'utf8'));
      try { await until(() => !alive(helper)); } catch { process.kill(helper, 'SIGKILL'); assert.fail(`${who}, lost: ${lost.join(' and ') || 'nothing'}`); }
    }
    stop();
  }
});

test('A program that can not be started leaves nothing on record', posixOnly, async () => {
  const store = crashFile('crosscheck', '/absent');
  const file = path.join(box, 'no-start');
  writeFileSync(file, '#!/absent/program\n', { mode: 0o755 });
  const outcome = await go('', { provider: ownAi('own-00000001', { kind: 'program', name: 'Mine', file, args: [] }), leftovers: new Leftovers(store) }) as { message: string };
  assert.match(outcome.message, /could not start/);
  await wait(300);
  assert.deepEqual(store.load(), []);
  assert.deepEqual(folders(), []);
});

// Closing is for good, so this comes last.
test('Closing the plugin stops no program that has ended, whatever Obsidian did not hear of', posixOnly, async t => {
  const three = async (lost: string[]) => {
    const stop = drop(t, lost);
    text(await go('no-newline'));
    await go('', { provider: mine('big', '5') });
    // The sign-in, the version and the models are asked like this.
    await exec('/bin/sh', ['-c', 'exit 0'], {}, box, 200);
    stop();
  };
  await three(['exit', 'close']);
  // With both lost, only the look once a second can tell.
  await wait(1300);
  await three(['close']);
  // Last and without a pause: one of the two is enough at once.
  await three(['exit']);
  assert.deepEqual(await signals(stopAllNow), []);
});

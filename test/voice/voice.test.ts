import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { spokenLines } from '../../src/ui/spoken';
import { wav } from '../../src/voice/recorder';
import { SoundFile, removeLeftovers } from '../../src/voice/sound-file';
import { patience, yap, yapWith } from '../../src/voice/yap';

const box = mkdtempSync(path.join(tmpdir(), 'voice-test-')), PATH = process.env.PATH;
const PLATFORM = Object.getOwnPropertyDescriptor(process, 'platform')!;
after(() => { process.env.PATH = PATH; Object.defineProperty(process, 'platform', PLATFORM); rmSync(box, { recursive: true, force: true }); });

// Read once, before any test says it is on another system.
const WINDOWS = PLATFORM.value === 'win32';
/** For what has to start the stand-in. Windows cannot run a shell script, and yap itself is only for Macs. */
const shell = { skip: WINDOWS && 'the stand-in for yap is a shell script' };

/** A stand-in for yap. It says what it is, or writes its arguments down and does what `script` says. */
function standIn(script: string, help = "echo 'SUBCOMMANDS: transcribe'") {
  const file = path.join(box, 'yap');
  writeFileSync(file, `#!/bin/sh\nif [ "$1" = --help ]; then ${help}; exit; fi\nprintf '%s\\n' "$@" > '${box}/arguments'\n${script}\n`);
  chmodSync(file, 0o755);
  process.env.PATH = `${box}${path.delimiter}${PATH}`;
}

test('a recording becomes a 16 kHz WAV file', () => {
  const bytes = Buffer.from(wav(new Float32Array([0, 1, -1, 2])));
  assert.equal(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 16), 'RIFFWAVEfmt ');
  assert.deepEqual([bytes.readUInt16LE(22), bytes.readUInt32LE(24), bytes.readUInt16LE(34), bytes.readUInt32LE(40)], [1, 16000, 16, 8]);
  assert.deepEqual([0, 1, 2, 3].map(i => bytes.readInt16LE(44 + i * 2)), [0, 32767, -32767, 32767]);
  assert.equal(bytes.length, 52);
});

test('the file is private, and gone when it was used', () => {
  const file = new SoundFile(new Uint8Array(3));
  // Windows has no such modes: the temporary folder is private to the account there.
  if (!WINDOWS) {
    assert.equal(statSync(file.path).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(file.path)).mode & 0o777, 0o700);
  }
  file.remove();
  assert.equal(existsSync(path.dirname(file.path)), false);
  file.remove();
});

test('files from a crash are removed at the next start, but not those of another open window', () => {
  const folder = (pid: number) => { const it = path.join(tmpdir(), `crosscheck-voice-${pid}-test`); mkdirSync(it, { recursive: true }); return it; };
  const crashed = folder(999999999), open = folder(process.ppid);
  removeLeftovers();
  assert.deepEqual([existsSync(crashed), existsSync(open)], [false, true]);
  utimesSync(open, 0, 0);
  removeLeftovers();
  assert.equal(existsSync(open), false);
});

/** Everything here believes it is on this system. */
function on(platform: string) { Object.defineProperty(process, 'platform', { ...PLATFORM, value: platform }); }
const never = () => assert.fail('one try is enough');
const go = () => new AbortController().signal;
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 50)); assert.ok(done()); };

test('yap is asked for plain text, and its words come back on one line', shell, async () => {
  on('darwin');
  standIn("printf 'What should the shop do\\n when it rains?\\n'");
  assert.equal(await yap.check(), undefined);
  assert.deepEqual(await yap.transcribe('/tmp/speech.wav', 1, go(), never), { text: 'What should the shop do when it rains?' });
  assert.equal(readFileSync(path.join(box, 'arguments'), 'utf8'), 'transcribe\n/tmp/speech.wav\n--txt\n');
  standIn('printf "\\n"');
  assert.deepEqual(await yap.transcribe('/tmp/speech.wav', 1, go(), never), { text: '' });
});

test('what goes wrong in yap is said plainly', shell, async () => {
  // Its own words, from its source.
  for (const [says, expected] of [
    ['The specified locale is not supported for speech transcription.', /language and region/],
    ['SpeechTranscriber is not available on this device.', /not available on this Mac/],
    ['The disk is full.', /could not be written down\. yap says: The disk is full\.$/],
  ] as const) {
    standIn(`echo 'Error: ${says}' >&2; exit 1`);
    const result = await yap.transcribe('/tmp/speech.wav', 1, go(), never);
    assert.match('problem' in result ? result.problem.message : '', expected);
  }
});

test('away from a Mac, a program called yap is not even started', async () => {
  const ran = path.join(box, 'ran');
  standIn(`touch '${ran}'`, `touch '${ran}'; echo transcribe`);
  for (const system of ['linux', 'win32']) {
    on(system);
    const { check, transcribe } = yapWith(patience);
    assert.match((await check())?.message ?? '', /^Talking works only on a Mac/);
    assert.ok('problem' in await transcribe('/tmp/speech.wav', 1, go(), never));
  }
  on('darwin');
  assert.equal(existsSync(ran), false);
});

test('another program called yap never gets a recording', shell, async () => {
  const ran = path.join(box, 'ran');
  // Made up. All that counts is that it does not say it transcribes.
  standIn(`touch '${ran}'`, "echo 'YAP Prolog'");
  const { check, transcribe } = yapWith(patience);
  assert.match((await check())?.message ?? '', /did not say that it is the yap that writes down speech/);
  assert.ok('problem' in await transcribe('/tmp/speech.wav', 1, go(), never));
  assert.equal(existsSync(ran), false);
});

test('yap is asked what it is only once', shell, async () => {
  const asked = path.join(box, 'asked');
  standIn("echo 'Yes.'", `echo x >> '${asked}'; echo transcribe`);
  const { check, transcribe } = yapWith(patience);
  for (let i = 0; i < 3; i++) {
    assert.equal(await check(), undefined);
    assert.deepEqual(await transcribe('/tmp/speech.wav', 1, go(), never), { text: 'Yes.' });
  }
  assert.equal(readFileSync(asked, 'utf8'), 'x\n');
});

test('another try begins after 1.5 seconds and a tenth of the recording', () => {
  assert.deepEqual([0, 10, 60, 300].map(patience), [1500, 2500, 7500, 31500]);
});

/** What each try does, in order. Gives the result and how often another try began, and makes sure that every process is gone. */
async function tries(scripts: string[], stop = go(), limit?: number) {
  const pids = path.join(box, 'pids');
  rmSync(pids, { force: true });
  standIn(`echo $$ >> '${pids}'\ncase $(wc -l < '${pids}' | tr -d ' ') in\n${scripts.map((script, i) => `${i + 1}) ${script};;`).join('\n')}\nesac`);
  let again = 0;
  const result = await yapWith(() => 700, limit).transcribe('/tmp/speech.wav', 1, stop, () => { again++; });
  const started = readFileSync(pids, 'utf8').trim().split('\n').map(Number);
  assert.equal(started.length, again + 1);
  assert.ok(started.every(gone), 'the file is removed next, so none may be left');
  return { result, again };
}
const STUCK = 'sleep 60', says = (text: string) => `echo '${text}'`, fails = (text: string) => `echo 'Error: ${text}' >&2; exit 1`;

test('the first yap that answers counts, and the others are ended', shell, async () => {
  assert.deepEqual(await tries([STUCK, says('Second.')]), { result: { text: 'Second.' }, again: 1 });
  assert.deepEqual(await tries([STUCK, STUCK, says('Third.')]), { result: { text: 'Third.' }, again: 2 });
  // The first one is left running, so it can still be the one that answers.
  assert.deepEqual(await tries([`sleep 2.5; ${says('First.')}`, STUCK, STUCK]), { result: { text: 'First.' }, again: 2 });
});

test('an error counts only when no other yap can still answer', shell, async () => {
  assert.deepEqual(await tries([`sleep 1.8; ${says('First.')}`, fails('No room.'), STUCK]), { result: { text: 'First.' }, again: 2 });
  assert.deepEqual(await tries([`sleep 1; ${fails('No room.')}`, says('Second.')]), { result: { text: 'Second.' }, again: 1 });
  const { result, again } = await tries([`sleep 2; ${fails('No room.')}`, `sleep 1; ${fails('No room.')}`, fails('No room.')]);
  assert.equal(again, 2);
  assert.match('problem' in result ? result.problem.message : '', /yap says: No room\.$/);
});

test('all of them together have one time limit, and it is said when it is reached', shell, async () => {
  const begun = Date.now(), { result, again } = await tries([STUCK, STUCK, STUCK], go(), 2500);
  assert.equal(again, 2);
  assert.ok(Date.now() - begun < 4000, 'a later try does not get its own full time');
  assert.match('problem' in result ? result.problem.message : '', /^It took more than 10 minutes/);
});

test('stopping ends every yap at once', shell, async () => {
  for (const running of [1, 2, 3]) {
    const stop = new AbortController(), pids = path.join(box, 'pids');
    const work = tries([STUCK, STUCK, STUCK], stop.signal);
    await until(() => existsSync(pids) && readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).length === running);
    stop.abort();
    assert.deepEqual(await work, { result: { text: '' }, again: running - 1 });
  }
  standIn(`touch '${box}/late'`);
  const stop = new AbortController();
  stop.abort();
  await yap.transcribe('/tmp/speech.wav', 1, stop.signal, never);
  assert.equal(existsSync(path.join(box, 'late')), false, 'nothing starts after it was stopped');
});

test('an answer sounds like sentences, without marks, code and addresses', () => {
  assert.deepEqual(spokenLines('## Rain\n\nRefund **every** trip. See [the rule](https://example.com/a?b=1) or https://www.example.com/x.\n\n- One\n- Two\n\n```js\nlet x = 1;\n```\n\n| Day | Price |\n| --- | --- |\n| Monday | 12.50 |'), [
    'Rain', 'Refund every trip. See the rule or a link to example.com', 'One', 'Two', 'There is a block of code here.', 'Day, Price', 'Monday, 12.50',
  ]);
  const long = spokenLines(Array(20).fill('A sentence about kayaks in the rain.').join(' '));
  assert.ok(long.length > 2 && long.every(line => line.length <= 220));
  assert.equal(long.join(' '), Array(20).fill('A sentence about kayaks in the rain.').join(' '));
  assert.deepEqual(spokenLines('---\n\n'), []);
});

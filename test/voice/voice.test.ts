import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { spokenLines } from '../../src/ui/spoken';
import { wav } from '../../src/voice/recorder';
import { SoundFile, removeLeftovers } from '../../src/voice/sound-file';
import { yap, yapWithin } from '../../src/voice/yap';

const box = mkdtempSync(path.join(tmpdir(), 'voice-test-')), PATH = process.env.PATH;
after(() => { process.env.PATH = PATH; rmSync(box, { recursive: true, force: true }); });

/** A stand-in for yap. It writes its arguments down, then does what `script` says. */
function standIn(script: string) {
  const file = path.join(box, 'yap');
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > '${box}/arguments'\n${script}\n`);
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
  assert.equal(statSync(file.path).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(file.path)).mode & 0o777, 0o700);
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

test('yap is asked for plain text, and its words come back on one line', async () => {
  standIn("printf 'What should the shop do\\n when it rains?\\n'");
  assert.equal(await yap.check(), undefined);
  assert.deepEqual(await yap.transcribe('/tmp/speech.wav', new AbortController().signal, () => assert.fail('it did not get stuck')), { text: 'What should the shop do when it rains?' });
  assert.equal(readFileSync(path.join(box, 'arguments'), 'utf8'), 'transcribe\n/tmp/speech.wav\n--txt\n');
  standIn('printf "\\n"');
  assert.deepEqual(await yap.transcribe('/tmp/speech.wav', new AbortController().signal, () => assert.fail('it did not get stuck')), { text: '' });
});

test('what goes wrong in yap is said plainly', async () => {
  // Its own words, from its source.
  for (const [says, expected] of [
    ['The specified locale is not supported for speech transcription.', /language and region/],
    ['SpeechTranscriber is not available on this device.', /not available on this Mac/],
    ['The disk is full.', /could not be written down\. yap says: The disk is full\.$/],
  ] as const) {
    standIn(`echo 'Error: ${says}' >&2; exit 1`);
    const result = await yap.transcribe('/tmp/speech.wav', new AbortController().signal, () => assert.fail('it did not get stuck'));
    assert.match('problem' in result ? result.problem.message : '', expected);
  }
});

const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 50)); assert.ok(done()); };

test('a yap that is stuck is stopped, and tried once more on the same recording', async () => {
  const first = path.join(box, 'first');
  standIn(`if [ -e '${first}' ]; then echo 'Refund the trip.'; else echo $$ > '${first}'; sleep 60; fi`);
  let again = 0;
  assert.deepEqual(await yapWithin(2000).transcribe('/tmp/speech.wav', new AbortController().signal, () => { again++; }), { text: 'Refund the trip.' });
  assert.equal(again, 1);
  await until(() => gone(Number(readFileSync(first, 'utf8'))));
  assert.match(readFileSync(path.join(box, 'arguments'), 'utf8'), /speech\.wav/);
});

test('stopping ends yap at once, in the first try and in the second', async () => {
  for (const tries of [1, 2]) {
    const pids = path.join(box, `pids-${tries}`), stop = new AbortController();
    standIn(`echo $$ >> '${pids}'; sleep 60`);
    const started = () => existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : [];
    const work = yapWithin(tries === 1 ? 60000 : 1500).transcribe('/tmp/speech.wav', stop.signal, () => {});
    await until(() => started().length === tries);
    stop.abort();
    assert.deepEqual(await work, { text: '' });
    await until(() => started().every(gone));
  }
  standIn(`touch '${box}/late'`);
  const stop = new AbortController();
  stop.abort();
  await yap.transcribe('/tmp/speech.wav', stop.signal, () => {});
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

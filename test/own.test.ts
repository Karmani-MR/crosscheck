import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { providers } from '../src/providers';
import { isModelName } from '../src/providers/types';
import { addressed, checkAddress, checkSetup, checkTyped, ownAi, readAnswer, readModels, readOwn, starters, type OwnSetup } from '../src/providers/own';
import { findProgram, type Host } from '../src/runtime/locate';
import { check, listModels, run, type RunInput } from '../src/runtime/run';
// @ts-expect-error The stand-in is plain JavaScript, shared with the Obsidian tests.
import { fakeServer } from './fixtures/fake-server.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'own-test-'));
after(() => rmSync(box, { recursive: true, force: true }));
// Only this file's runs make their folders here.
const temporary = path.join(box, 'tmp');
mkdirSync(temporary);
process.env.TMPDIR = temporary;
const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX system' };
const file = path.resolve('test/fixtures/fake-program.mjs');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const host: Host = { env: { PATH: process.env.PATH }, home: box, shellPath: async () => '' };
const program = (...args: string[]) => ownAi('own-00000001', { kind: 'program', name: 'Mine', file, args });
const server = (url: string) => ownAi('own-00000002', { kind: 'server', name: 'Local', url });
const ask = (provider: RunInput['provider'], more: Partial<RunInput> = {}) => run({ provider, prompt: 'hello', timeoutSeconds: 20, graceMs: 150, host, ...more });
type Kept = { status: string; message: string; partial: string; text: string; notSent?: true };

test('A server can only be on this computer, however its address is written', () => {
  for (const [typed, kept] of [
    ['http://localhost:11434/v1', 'http://localhost:11434/v1'], [' http://127.0.0.1:1234/v1/ ', 'http://127.0.0.1:1234/v1'],
    ['http://localhost:8080', 'http://localhost:8080/v1'], ['HTTP://LOCALHOST:80/api', 'http://localhost/api'], ['http://[::1]:5000', 'http://[::1]:5000/v1'],
    // Other ways to write 127.0.0.1, which the address reader turns into that.
    ['http://2130706433:80/v1', 'http://127.0.0.1/v1'],
  ]) assert.deepEqual(checkAddress(typed!), { ok: true, value: kept }, typed);
  for (const typed of [
    '', 'localhost:11434', 'https://localhost/v1', 'https://api.example.com/v1', 'http://example.com', 'http://0.0.0.0:11434', 'http://192.168.1.2:11434',
    'http://localhost.example.com', 'http://localhost@example.com', 'http://127.0.0.1.nip.io', 'http://me:pw@localhost:1', 'http://localhost:1/v1?key=a', 'http://localhost:1/#a', 'file:///etc/passwd', 'http://[::ffff:8.8.8.8]',
  ]) assert.equal(checkAddress(typed).ok, false, typed);
});

test('An added AI cannot pass for a built-in one, or carry marks into a page', () => {
  const setup = (name: string): OwnSetup => ({ kind: 'server', name, url: 'http://localhost:1' });
  for (const name of ['Codex', ' claude ', 'PERPLEXITY', '', 'a'.repeat(41), 'x](http://a)', '<b>', 'A · B', 'a\nb', '`$= x`', 'Name (added)', '-x', 'a\u202eb', '![[x]]'])
    assert.equal(checkTyped(setup(name), []).ok, false, JSON.stringify(name));
  assert.equal(checkSetup(setup('mine'), ['Mine']).ok, false);
  // A lookalike letter gets through, and is marked all the same.
  const cyrillic = checkSetup(setup('Сodex'));
  assert.ok(cyrillic.ok);
  const ai = ownAi('own-00000001', cyrillic.value);
  assert.equal(ai.name, 'Сodex (added)');
  assert.ok(!providers.some(p => p.name === ai.name || (p.id as string) === ai.id));
});

test('An added AI outlives a built-in one that later gets the same name, and keeps its task notes', () => {
  const at = (id: string, name: string) => ({ id, setup: { kind: 'online', name, url: 'https://a.example/v1', key: { secret: 'mine' } } });
  for (const name of ['Gemini', ...providers.flatMap(p => [p.id, p.name])].filter(it => /^[\w ]+$/.test(it))) {
    const [ai, ...none] = readOwn([at('own-0123abcd', name)]);
    assert.deepEqual([ai?.id, ai?.name, none.length], ['own-0123abcd', `${name} (added)`, 0]);
    // Its key or address can still be changed. Taking such a name for a new one is refused, except for Gemini, which no built-in one is called.
    assert.ok(checkTyped({ ...ai!.setup, name: ` ${name}` }, [ai!], ai).ok, name);
    assert.equal(checkTyped(ai!.setup, []).ok, name === 'Gemini', name);
    assert.equal(addressed(name.toUpperCase(), [ai!]), ai, name);
    assert.equal(addressed(`${name} (added)`, [ai!]), ai, name);
  }
  // Without an added one, a note for Gemini has nobody to go to, whatever is built in.
  assert.equal(addressed('gemini', []), undefined);
  for (const p of providers) assert.deepEqual([addressed(p.id, []), addressed(` ${p.name} `, [])], [p, p]);
  assert.equal(addressed('', []), undefined);
});

test('What local storage holds is checked again, and what does not fit is left out', () => {
  const good = { id: 'own-0123abcd', setup: { kind: 'program', name: 'Mine', file: '/bin/x', args: ['a'] } };
  assert.deepEqual(readOwn([good, good, null, 1, { id: 'codex', setup: good.setup }, { ...good, id: 'own-zzzzzzzz' },
    { id: 'own-00000001', setup: { ...good.setup, name: 'Other', args: 'a' } }, { id: 'own-00000002', setup: { kind: 'server', name: 'Far', url: 'http://example.com' } },
    { id: 'own-00000003', setup: { ...good.setup } }]).map(ai => ai.id), ['own-0123abcd']);
  for (const saved of [null, undefined, 'x', {}]) assert.deepEqual(readOwn(saved), []);
});

test('Obvious key pastes do not become names, model IDs, paths, arguments, addresses or key references', () => {
  const program = { kind: 'program' as const, name: 'Mine', file: '/bin/x', args: [] };
  for (const value of ['sk-' + 'example'.repeat(3), 'gsk_' + 'example'.repeat(3), 'AIza' + 'example'.repeat(4)]) {
    assert.equal(isModelName(value), false);
    for (const setup of [
      { ...program, name: value }, { ...program, file: '/bin/' + value }, { ...program, args: [value] },
      { kind: 'online' as const, name: 'Mine', url: 'https://example.org/' + value, key: { env: 'MY_KEY' } },
      { kind: 'online' as const, name: 'Mine', url: 'https://example.org', key: { secret: value } },
    ]) {
      const result = checkSetup(setup);
      assert.ok(!result.ok && !result.message.includes(value));
    }
  }
  assert.ok(!checkSetup({ ...program, args: ['--api-key', 'example'] }).ok);
});

test('Every starting point is a valid setup once its blanks are filled', () => {
  assert.equal(new Set(starters.map(s => s.label)).size, starters.length);
  for (const { label, setup } of starters) if (setup.name) assert.ok(checkSetup(setup.kind === 'online' ? { ...setup, key: { secret: 'mine' } } : setup).ok, label);
});

test('A program gets the question on standard input only, in an empty folder, with its arguments as a list', posixOnly, async () => {
  const prompt = '$(touch /tmp/pwned) `id` "; rm -rf ~ #\n--flag\n🌊\\';
  const outcome = await ask(program('echo', '--model', '{model}', 'a b; $(id)', '--x={model}'), { prompt, model: 'org/some:model' }) as Kept;
  assert.equal(outcome.status, 'answered', outcome.message);
  assert.deepEqual(JSON.parse(outcome.text), { args: ['--model', 'org/some:model', 'a b; $(id)', '--x=org/some:model'], prompt, folder: [] });
});

test('A model name is needed where the arguments ask for one, and cannot be a flag', posixOnly, async () => {
  const ai = program('echo', '{model}');
  assert.match((await ask(ai) as Kept).message, /Choose a model for Mine \(added\) first/);
  for (const model of ['--evil', 'a b', '-c']) assert.equal((await ask(ai, { model })).status, 'failed', model);
});

test('Only a program that ends well by itself has answered, and what it said until then is kept', posixOnly, async () => {
  for (const [mode, partial, message] of [
    ['fails', 'Half of an', /exit 3.*Out of credit/], ['code 124', 'Half', /exit 124/], ['killed', 'Half', /ended before finishing/], ['quiet', '', /without an answer/],
  ] as const) {
    const outcome = await ask(program(mode)) as Kept;
    assert.equal(outcome.status, 'failed', mode);
    assert.equal(outcome.partial.trim(), partial, mode);
    assert.match(outcome.message, message);
    assert.ok(!outcome.message.includes('abc123secret'));
  }
  assert.equal((await ask(program('colour')) as Kept).text, 'Green\nand plain\n');
  assert.equal((await ask(ownAi('own-00000001', { kind: 'program', name: 'Mine', file: path.join(box, 'gone'), args: [] }))).status, 'missing');
});

test('Stop, a time limit and endless output end a program, and none of them is an answer', posixOnly, async () => {
  const control = new AbortController();
  setTimeout(() => control.abort(), 1500);
  const [stopped, late, flood, big, whole] = await Promise.all([
    ask(program('slow'), { signal: control.signal }), ask(program('slow'), { timeoutSeconds: 1.5 }), ask(program('flood')), ask(program('big', '600000')), ask(program('big', '500000')),
  ]) as Kept[];
  assert.deepEqual([stopped!.status, stopped!.partial], ['stopped', 'Half of an\n']);
  assert.deepEqual([late!.status, late!.partial], ['timed-out', 'Half of an\n']);
  for (const it of [flood!, big!]) { assert.equal(it.status, 'failed'); assert.match(it.message, /more output/); }
  assert.deepEqual([whole!.status, whole!.text.length], ['answered', 500000]);
  if (tmpdir() === temporary) assert.deepEqual(readdirSync(temporary), [], 'a working folder was left behind');
});

test('A program is looked up once, when it is saved', posixOnly, async () => {
  assert.equal(await findProgram('node', { ...host, env: { PATH: path.dirname(process.execPath) } }), process.execPath);
  assert.equal(await findProgram('no-such-program-here', host), undefined);
  assert.equal(await findProgram(box, host), undefined);
});

test('A server gets one message with the text, and nothing else about the user', async () => {
  const it = await fakeServer();
  try {
    const ai = server(it.url), outcome = await ask(ai, { model: 'stand-in:small', prompt: 'Straße 🌊' }) as Kept;
    assert.deepEqual([outcome.status, outcome.text], ['answered', 'Ready.']);
    const { headers, ...sent } = it.asked[0];
    assert.deepEqual(sent, { model: 'stand-in:small', messages: [{ role: 'user', content: 'Straße 🌊' }], stream: false });
    assert.deepEqual(Object.keys(headers).sort(), ['accept', 'connection', 'content-length', 'content-type', 'host']);
    assert.deepEqual((await listModels(ai)).map(m => m.id), ['stand-in:small', 'stand-in/large']);
    assert.equal((await check(ai)).state, 'unknown', 'being there is not proof that it answers');
    assert.match((await ask(ai) as Kept).message, /Choose a model/);
    assert.equal(it.asked.length, 1);
  } finally { await it.close(); }
});

test('What may no longer be sent reaches neither an added program nor an added server', async () => {
  const stillAllowed = () => 'It was taken away.', it = await fakeServer();
  try {
    const outcome = await ask(server(it.url), { model: 'm', stillAllowed }) as Kept;
    assert.deepEqual([outcome.status, outcome.notSent, outcome.message], ['failed', true, 'It was taken away.']);
    assert.equal(it.asked.length, 0);
    assert.equal((await ask(server(it.url), { model: 'm', stillAllowed: () => undefined })).status, 'answered');
  } finally { await it.close(); }
  if (process.platform === 'win32') return;
  const log = path.join(box, 'program-log'), env = { ...host.env, FAKE_TOOL_LOG: log };
  assert.equal((await ask(program('ask'), { stillAllowed, host: { ...host, env } }) as Kept).notSent, true);
  assert.ok(!existsSync(log));
  assert.equal((await ask(program('ask'), { stillAllowed: () => undefined, host: { ...host, env } })).status, 'answered');
  assert.ok(existsSync(log), 'the log would have shown it');
});

test('Only a whole answer from a server counts', async () => {
  const it = await fakeServer(), other = await fakeServer();
  const choice = (content: unknown, finish_reason?: string) => ({ choices: [{ message: { content }, finish_reason }] });
  try {
    const go = async (next: unknown, more: Partial<RunInput> = {}) => { it.next = next; return await ask(server(it.url), { model: 'm', ...more }) as Kept; };
    type Reply = (response: ServerResponse, status: number, value: unknown) => void;
    const say = (status: number, value: unknown) => (response: ServerResponse, reply: Reply) => reply(response, status, value);
    for (const [name, next, message, partial] of [
      ['cut at a length', say(200, choice('Half', 'length')), /cut off/, 'Half'],
      ['no reason given', say(200, choice('Half')), /did not say/, 'Half'],
      ['wants a tool', say(200, choice(null, 'tool_calls')), /did not say/, ''],
      ['empty', say(200, choice('  ', 'stop')), /without an answer/, ''],
      ['another format', say(200, { hello: 1 }), /OpenAI chat format/, ''],
      ['an error', say(404, { error: { message: 'model "m" not found' } }), /error 404.*not found/, ''],
      ['cut off by the connection', (r: ServerResponse) => { r.writeHead(200, { 'content-length': 500 }); r.write('{"choices"'); setTimeout(() => r.destroy(), 50); }, /./, ''],
      ['cut off between pieces', (r: ServerResponse) => { r.writeHead(200); r.write(JSON.stringify(choice('All', 'stop'))); setTimeout(() => r.destroy(), 50); }, /./, ''],
      ['a redirect', (r: ServerResponse) => { r.writeHead(307, { location: `${other.url}/chat/completions` }); r.end(); }, /another address/, ''],
    ] as const) {
      const outcome = await go(next);
      assert.equal(outcome.status, 'failed', name);
      assert.match(outcome.message, message, name);
      assert.equal(outcome.partial, partial, name);
    }
    assert.deepEqual(other.seen, [], 'nothing went to the other address');
    assert.equal((await go(() => {}, { timeoutSeconds: 0.3 })).status, 'timed-out');
    const control = new AbortController();
    setTimeout(() => control.abort(), 300);
    assert.equal((await go(() => {}, { signal: control.signal })).status, 'stopped');
  } finally { await it.close(); await other.close(); }
  const outcome = await ask(server(it.url), { model: 'm' }) as Kept;
  assert.deepEqual([outcome.status, outcome.message], ['missing', `Local (added) did not answer at 127.0.0.1:${it.port}. Start it, then check again.`]);
  assert.equal((await check(server(it.url))).state, 'missing');
});

test('What a server says is read as data', () => {
  for (const body of ['', 'null', '[]', '{"choices":[]}', '{"choices":{}}']) assert.ok(readAnswer(body).problem, body);
  assert.deepEqual(readModels('{"data":[{"id":"a"},{"id":"--x"},{"id":1},null,{"id":"b c"}]}'), [{ id: 'a', name: 'a' }]);
  for (const body of ['', 'null', '{"data":1}']) assert.equal(readModels(body), undefined);
});

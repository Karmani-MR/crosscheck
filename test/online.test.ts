import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { checkOnline, checkSetup, ownAi, readOwn, type KeyPlace, type OwnSetup } from '../src/providers/own';
import type { Vault } from '../src/runtime/key';
import { forgetShell } from '../src/runtime/locate';
import { check, listModels, run, type RunInput } from '../src/runtime/run';
// @ts-expect-error The stand-in is plain JavaScript, shared with the Obsidian tests.
import { fakeServer } from './fixtures/fake-server.mjs';

// Made up for this file. No real service or key is used in any test.
const KEY = 'stand-in-key/0123456789';
const box = mkdtempSync(path.join(tmpdir(), 'online-test-'));
const vault: Vault = { get: name => name === 'mine' ? KEY : null };
const online = (url: string, key: KeyPlace = { secret: 'mine' }) => ownAi('own-00000001', { kind: 'online', name: 'Far', url, key });
const ask = (provider: RunInput['provider'], more: Partial<RunInput> = {}) => run({ provider, prompt: 'hello', model: 'm', timeoutSeconds: 20, vault, ...more }) as Promise<Kept>;
type Kept = { status: string; message: string; partial: string; text: string; notSent?: true };
const real = https.request;
let tls: { cert: Buffer; key: Buffer } | undefined;

before(() => {
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
      '-keyout', path.join(box, 'key.pem'), '-out', path.join(box, 'cert.pem')], { stdio: 'ignore' });
    tls = { key: readFileSync(path.join(box, 'key.pem')), cert: readFileSync(path.join(box, 'cert.pem')) };
  } catch { /* no openssl here */ }
});
after(() => { https.request = real; rmSync(box, { recursive: true, force: true }); });
/** Only the stand-in's certificate is trusted besides the usual ones. Everything else about the request is as in the app. */
const trust = () => { https.request = ((url: string, options: object, ...rest: []) => real(url, { ...options, ca: tls!.cert }, ...rest)) as typeof https.request; };

test('A service online needs https, and nothing secret fits in its address', () => {
  for (const [typed, kept] of [
    ['https://api.example.com/v1', 'https://api.example.com/v1'], [' https://api.example.com/v1/ ', 'https://api.example.com/v1'],
    ['https://api.example.com/v1/chat/completions', 'https://api.example.com/v1'], ['https://api.example.com', 'https://api.example.com'],
    // Lookalike letters are shown as what they are.
    ['https://арi.example.com/v1', 'https://xn--i-7sb2c.example.com/v1'],
  ]) assert.deepEqual(checkOnline(typed!), { ok: true, value: kept }, typed);
  for (const typed of ['', 'api.example.com', 'http://api.example.com/v1', 'https://me:pw@api.example.com', 'https://api.example.com/v1?key=a', 'https://api.example.com/#a', 'file:///a'])
    assert.equal(checkOnline(typed).ok, false, typed);
});

test('A key typed where a name belongs is refused, never saved and never repeated', () => {
  const setup = (key: KeyPlace): OwnSetup => ({ kind: 'online', name: 'Far', url: 'https://example.com/v1', key });
  for (const env of ['sk-abcdef0123456789', 'AIzaSyA1234567890abcdef', 'abcdef0123456789', '$HOME', 'A B', '', 'A'.repeat(61)]) {
    const checked = checkSetup(setup({ env }));
    assert.ok(!checked.ok, env);
    if (env) assert.ok(!checked.message.includes(env), env);
  }
  assert.ok(checkSetup(setup({ env: 'FAR_API_KEY' })).ok);
  assert.ok(!checkSetup(setup({ secret: '' })).ok);
  // Only the name of the key's place is kept, whatever else was in there.
  const [kept] = readOwn([{ id: 'own-00000001', setup: { ...setup({ secret: 'mine' }), value: KEY, key: { secret: 'mine', value: KEY } } }]);
  assert.ok(kept);
  assert.ok(!JSON.stringify(kept).includes(KEY));
  assert.deepEqual(readOwn([{ id: 'own-00000001', setup: { ...setup({ secret: 'mine' }), key: undefined } }, { id: 'own-00000002', setup: { ...setup({ secret: 'mine' }), key: { env: 5 } } }]), []);
});

test('The key goes only to the address in the settings, only when asked, and never into what is shown', async t => {
  if (!tls) { t.skip('needs openssl'); return; }
  const it = await fakeServer({ host: '127.0.0.1', tls }), other = await fakeServer({ tls }), url = it.url.replace('127.0.0.1', 'localhost'), ai = online(url);
  try {
    // Its certificate is not trusted yet, so not even the key may leave.
    const distrusted = await ask(ai);
    assert.equal(distrusted.status, 'failed');
    assert.match(distrusted.message, /certificate/);
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try { assert.equal((await ask(ai)).status, 'failed', 'a setting for other programs does not turn the check off'); } finally { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; }
    assert.deepEqual(it.seen, []);
    trust();

    // Nothing is contacted without a press.
    assert.deepEqual(await check(ai), { state: 'unknown', message: 'Not contacted yet. Crosscheck contacts it only when you press a button.' });
    assert.deepEqual(await listModels(ai), []);
    assert.deepEqual(it.seen, []);

    assert.deepEqual([(await ask(ai)).text, it.keys], ['Ready.', [`Bearer ${KEY}`]]);
    const { headers, ...sent } = it.asked[0];
    assert.deepEqual(sent, { model: 'm', messages: [{ role: 'user', content: 'hello' }], stream: false });
    assert.deepEqual(Object.keys(headers).sort(), ['accept', 'authorization', 'connection', 'content-length', 'content-type', 'host']);

    const pressed = await check(ai, '', undefined, { vault });
    assert.equal(pressed.state, 'unknown', 'a list of models does not prove that the key works');
    assert.ok('models' in pressed && pressed.models?.length === 2);

    type Reply = (response: ServerResponse, status: number, value: unknown) => void;
    const say = (status: number, value: unknown) => (response: ServerResponse, reply: Reply) => reply(response, status, value);
    const choice = (content: string, finish_reason = 'stop') => ({ choices: [{ message: { content }, finish_reason }] });
    for (const [name, next, message] of [
      ['refused', say(401, { error: { message: `Wrong key: ${KEY.slice(0, 9)}***${KEY.slice(-4)}` } }), /did not accept the key.*401/],
      ['not allowed', say(403, { error: KEY }), /403/],
      ['repeated in an error', say(400, { error: { message: `Bad: ${KEY}` } }), /Bad: \[hidden\]/],
      ['repeated in half an answer', say(200, choice(`It is ${KEY}`, 'length')), /cut off/],
      ['a redirect', (r: ServerResponse) => { r.writeHead(307, { location: `${other.url}/chat/completions` }); r.end(); }, /another address/],
    ] as const) {
      it.next = next;
      const outcome = await ask(ai);
      assert.equal(outcome.status, 'failed', name);
      assert.match(outcome.message, message, name);
      assert.ok(!JSON.stringify(outcome).includes(KEY.slice(0, 9)) && !JSON.stringify(outcome).includes(KEY.slice(-4)), name);
    }
    it.next = `You sent ${KEY}`;
    assert.equal((await ask(ai)).text, 'You sent [hidden]');
    // JSON may write a slash in two ways.
    it.next = (r: ServerResponse) => { r.writeHead(200); r.end(JSON.stringify(choice(`Sent ${KEY}`)).replaceAll('/', '\\/').replace('stand', '\\u0073tand')); };
    assert.equal((await ask(ai)).text, 'Sent [hidden]');
    it.models = [KEY, 'fine'];
    const listed = await check(ai, '', undefined, { vault });
    assert.deepEqual('models' in listed && listed.models?.map(m => m.id), ['fine']);
    assert.deepEqual([other.seen, other.keys], [[], []], 'nothing went to the other address');

    it.next = () => {};
    const control = new AbortController();
    setTimeout(() => control.abort(), 300);
    const stopped = await ask(ai, { signal: control.signal });
    assert.equal(stopped.status, 'stopped');
    assert.match(stopped.message, /may still finish and charge/);
  } finally { https.request = real; await it.close(); await other.close(); }
});

test('What is taken away while the key is read is not sent, and the key stays here too', async t => {
  if (!tls) { t.skip('needs openssl'); return; }
  const it = await fakeServer({ host: '127.0.0.1', tls }), ai = online(it.url.replace('127.0.0.1', 'localhost'));
  trust();
  let why: string | undefined;
  try {
    const outcome = await ask(ai, { stillAllowed: () => why, vault: { get: () => { why = 'It was taken away.'; return KEY; } } });
    assert.deepEqual([outcome.status, outcome.notSent, outcome.message], ['failed', true, 'It was taken away.']);
    assert.deepEqual([it.seen, it.keys], [[], []]);
    let read = 0;
    const early = await ask(ai, { stillAllowed: () => 'Not allowed.', vault: { get: () => { read++; return KEY; } } });
    assert.deepEqual([early.status, early.notSent, early.message, read], ['failed', true, 'Not allowed.', 0]);
    assert.deepEqual([it.seen, it.keys], [[], []]);
  } finally { await it.close(); https.request = real; }
});

test('Without a key that is kept safely, nothing is sent', async () => {
  let sent = 0;
  https.request = (() => { sent++; throw new Error('not in this test'); }) as unknown as typeof https.request;
  try {
    for (const [ai, more, message] of [
      [online('https://localhost:1/v1'), { vault: undefined }, /cannot keep a key safely/],
      [online('https://localhost:1/v1', { secret: 'gone' }), {}, /There is no key in Obsidian's key storage/],
      [online('https://localhost:1/v1'), { vault: { get: () => 'two\nlines of text' } }, /does not look like a key/],
      [online('https://localhost:1/v1'), { vault: { get: () => { throw new Error(KEY); } } }, /could not read the key/],
      [online('https://localhost:1/v1', { env: 'CROSSCHECK_NO_SUCH_KEY' }), {}, /no key in the environment variable CROSSCHECK_NO_SUCH_KEY/],
    ] as const) {
      const outcome = await ask(ai, more as Partial<RunInput>);
      assert.equal(outcome.status, 'failed');
      assert.match(outcome.message, message);
      assert.ok(!outcome.message.includes(KEY));
    }
    assert.equal(sent, 0);
    let read = 0;
    const early = await ask(online('https://localhost:1/v1'), { vault: { get: () => { read++; return KEY; } }, signal: AbortSignal.abort() });
    assert.deepEqual([early.status, read, sent], ['stopped', 0, 0]);
    // An address that lost its https after it was saved.
    const ai = { ...online('https://localhost:1/v1'), url: 'http://localhost:1/v1' } as RunInput['provider'];
    assert.match((await ask(ai)).message, /starts with https/);
    assert.equal(sent, 0);
  } finally { https.request = real; }
});

test('A variable set only for the terminal is found, and read again after it was missing or refused', { skip: process.platform === 'win32' && 'needs a POSIX system' }, async () => {
  const shell = path.join(box, 'shell'), log = path.join(box, 'log'), was = process.env.SHELL;
  const says = (value: string) => { writeFileSync(shell, `#!/bin/sh\necho x >> '${log}'\nCROSSCHECK_TEST_KEY='${value}'\nexport CROSSCHECK_TEST_KEY\nshift\nexec /bin/sh -c "$1"\n`); chmodSync(shell, 0o755); };
  const starts = () => readFileSync(log, 'utf8').trim().split('\n').length;
  const seen: unknown[] = [];
  https.request = ((_url: string, options: { headers: Record<string, unknown> }) => { seen.push(options.headers.authorization); throw new Error('far enough'); }) as unknown as typeof https.request;
  process.env.SHELL = shell;
  try {
    const ai = online('https://localhost:1/v1', { env: 'CROSSCHECK_TEST_KEY' });
    says('');
    assert.match((await ask(ai)).message, /There is no key/);
    says(KEY);
    await ask(ai);
    await ask(ai);
    assert.deepEqual([seen, starts()], [[`Bearer ${KEY}`, `Bearer ${KEY}`], 2]);
  } finally { https.request = real; process.env.SHELL = was; forgetShell('CROSSCHECK_TEST_KEY'); }
});

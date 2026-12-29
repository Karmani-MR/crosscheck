// Closing happens once and for good, so it has a file, and with that a process, of its own.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { ownAi } from '../src/providers/own';
import { codex } from '../src/providers/codex';
import { readShellPath, type Host } from '../src/runtime/locate';
import { stopAllNow } from '../src/runtime/process';
import { check, listModels, run } from '../src/runtime/run';
// @ts-expect-error The stand-in is plain JavaScript, shared with the Obsidian tests.
import { fakeServer } from './fixtures/fake-server.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'closing-test-')), log = path.join(box, 'log');
after(() => rmSync(box, { recursive: true, force: true }));
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const script = (name: string, body: string) => {
  const file = path.join(box, name);
  writeFileSync(file, `#!/bin/sh\ntrap '' INT TERM\n${body}`);
  chmodSync(file, 0o755);
  return file;
};
const record = `echo "$$ $1" >> '${log}'\nsleep 20\n`;
const started = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
const alive = (pid: string) => /^\s*[^Z\s]/.test(spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).stdout);

test('Closing ends every process, short checks included, and nothing starts after it', { skip: process.platform === 'win32' && 'needs a POSIX system' }, async () => {
  const slow = script('slow', record);
  const signedIn = script('signed-in', `if [ "$1" = login ]; then echo 'Logged in'; exit 0; fi\n${record}`);
  const host: Host = { env: { PATH: process.env.PATH }, home: box, shellPath: async () => '' };
  const ask = (file: string) => run({ provider: codex, prompt: 'hello', file, timeoutSeconds: 20, graceMs: 60000, host });
  const everything = () => Promise.all([
    check(codex, slow, host), listModels(codex, slow, host), readShellPath({ SHELL: slow, PATH: process.env.PATH }, box), ask(slow), ask(signedIn),
  ]);

  const server = await fakeServer();
  server.next = () => {};
  const waiting = run({ provider: ownAi('own-00000001', { kind: 'server', name: 'Local', url: server.url }), model: 'm', prompt: 'hello', timeoutSeconds: 60 });
  const first = everything();
  for (let i = 0; i < 100 && started().length < 6; i++) await wait(50);
  const lines = started();
  // Version and sign-in from the check, the model list, the login shell, the sign-in before a question, and a question.
  assert.equal(lines.length, 6, lines.join('\n'));
  stopAllNow();
  await wait(500);
  assert.deepEqual(lines.filter(line => alive(line.split(' ')[0]!)), []);
  await first;
  assert.equal((await waiting).status, 'stopped');
  await server.close();
  const [, , , ...asked] = await everything();
  await wait(300);
  assert.deepEqual(started(), lines);
  assert.deepEqual(asked.map(outcome => outcome.status), ['failed', 'failed']);

  // Nor does anything go to a server after it.
  const { asked: got, close, url } = await fakeServer(), local = ownAi('own-00000001', { kind: 'server', name: 'Local', url });
  assert.equal((await run({ provider: local, model: 'm', prompt: 'hello', timeoutSeconds: 5 })).status, 'failed');
  assert.equal(got.length, 0);
  await close();
});

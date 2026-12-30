// Model names come from what the installed tool or server says. Stand-ins only: no AI is asked.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { claude } from '../src/providers/claude';
import { codex } from '../src/providers/codex';
import { readAnswer } from '../src/providers/own';
import { answeredBy } from '../src/providers/types';
import type { Host } from '../src/runtime/locate';
import { listModels, run } from '../src/runtime/run';

const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX system' };
const box = mkdtempSync(path.join(tmpdir(), 'models-test-'));
after(() => rmSync(box, { recursive: true, force: true }));

const list = claude.models as { args: string[]; input: string; read(r: { code: number; stdout: string; stderr: string }): { id: string; name: string; group?: string }[] };
const read = (stdout: string) => list.read({ code: 0, stdout, stderr: '' });
/** The shape of Claude Code's reply to its handshake. The IDs are made up, so nothing here is a version table. */
const said = (fable: string) => [
  { type: 'system', subtype: 'ui_invalidate' },
  { type: 'control_response', response: { subtype: 'success', response: { models: [
    { value: 'default', resolvedModel: 'claude-opus-9' }, { value: 'opus', resolvedModel: 'claude-opus-9' },
    { value: 'fable', resolvedModel: fable }, { value: 'claude-opus-9', resolvedModel: 'claude-opus-9' },
    { value: 'sonnet' }, { value: '--flag', resolvedModel: 'x y' }, null,
  ] } } },
].map(line => JSON.stringify(line)).join('\n');

test('Claude: each alias shows the exact ID this install gives it, and each exact ID can be pinned', () => {
  const found = read(said('claude-fable-7-1'));
  assert.deepEqual(found.map(m => [m.id, m.name]), [
    ['', 'Default model (exact version shown after the answer)'],
    ['opus', 'Opus: now claude-opus-9'], ['fable', 'Fable: now claude-fable-7-1'], ['sonnet', 'Sonnet: exact version shown after the answer'],
    ['claude-opus-9', 'claude-opus-9'], ['claude-fable-7-1', 'claude-fable-7-1'],
  ]);
  // Another install, another answer.
  assert.ok(read(said('claude-fable-7-2')).some(m => m.name === 'Fable: now claude-fable-7-2'));
});

test('Claude: where the tool does not list its models, no version is claimed', () => {
  for (const stdout of ['', 'error: unknown option', '{"type":"control_response","response":{"subtype":"error"}}', '{"type":"result"}']) {
    const found = read(stdout);
    assert.deepEqual(found.map(m => m.id), ['', 'fable', 'opus', 'sonnet', 'haiku'], stdout);
    for (const m of found) assert.match(m.name, /exact version shown after the answer/);
  }
});

test('Claude: a pinned ID is sent exactly as picked, and the handshake holds no question', () => {
  const args = claude.args({ model: 'claude-fable-7-1', timeoutSeconds: 60 });
  assert.equal(args[args.indexOf('--model') + 1], 'claude-fable-7-1');
  const hello = JSON.parse(list.input);
  assert.deepEqual([hello.type, hello.request], ['control_request', { subtype: 'initialize' }]);
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(list.args.includes(flag), flag);
  assert.ok(!list.args.includes('--model'));
});

test('Claude: the model list is read from the tool, and the answer says which ID gave it', posixOnly, async () => {
  const file = path.join(box, 'claude');
  writeFileSync(file, `#!/usr/bin/env node
const args = process.argv.slice(2), say = it => console.log(JSON.stringify(it));
if (args[0] === 'auth') { say({ loggedIn: true }); process.exit(0); }
let input = '';
process.stdin.on('data', d => input += d).on('end', () => {
  if (args.includes('--input-format')) {
    if (JSON.parse(input).request.subtype === 'initialize') say({ type: 'control_response', response: { response: { models: [{ value: 'opus', resolvedModel: 'claude-opus-9' }] } } });
    return;
  }
  say({ type: 'system', subtype: 'init', session_id: 's', model: args[args.indexOf('--model') + 1] });
  say({ type: 'assistant', message: { model: 'claude-opus-9', content: [{ type: 'text', text: 'Yes' }] } });
  say({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'no' }] } });
  say({ type: 'result', subtype: 'success', is_error: false, result: '' });
});
`);
  chmodSync(file, 0o755);
  const on: Host = { env: { PATH: process.env.PATH }, home: box, shellPath: async () => '' };
  assert.deepEqual((await listModels(claude, file, on)).map(m => m.id), ['', 'opus', 'claude-opus-9']);
  const outcome = await run({ provider: claude, prompt: 'hello', model: 'claude-opus-8', file, host: on, timeoutSeconds: 20 });
  assert.equal(outcome.status === 'answered' && outcome.model, 'claude-opus-9');
});

test('A swap to another model is said, and an alias or a dated form of the same ID is not one', () => {
  assert.equal(answeredBy('', 'claude-opus-9'), 'claude-opus-9');
  assert.equal(answeredBy('opus', 'claude-opus-9'), 'claude-opus-9');
  assert.equal(answeredBy('claude-opus-9', 'claude-opus-9'), 'claude-opus-9');
  assert.equal(answeredBy('claude-haiku-9', 'claude-haiku-9-20990101'), 'claude-haiku-9-20990101');
  assert.equal(answeredBy('gpt-9', 'gpt-9-2099-01-01'), 'gpt-9-2099-01-01');
  assert.equal(answeredBy('claude-opus-4', 'claude-opus-4-1'), 'claude-opus-4-1; you chose claude-opus-4');
  assert.equal(answeredBy('claude-opus-4-1', 'claude-opus-9'), 'claude-opus-9; you chose claude-opus-4-1');
});

test('Codex shows the ID it will be sent, and a server only a name that could be one', () => {
  const models = codex.models as { read(r: { code: number; stdout: string; stderr: string }): { id: string; name: string }[] };
  const stdout = JSON.stringify({ models: [{ slug: 'gpt-9-mini', display_name: 'GPT Mini', visibility: 'list' }, { slug: 'gpt-9', display_name: 'GPT-9', visibility: 'list' }] });
  assert.deepEqual(models.read({ code: 0, stdout, stderr: '' }).map(m => m.name), ['GPT Mini (gpt-9-mini)', 'GPT-9']);
  const reply = (model: unknown) => JSON.stringify({ model, choices: [{ message: { content: 'Yes' }, finish_reason: 'stop' }] });
  assert.equal(readAnswer(reply('llama9:8b')).model, 'llama9:8b');
  for (const odd of [undefined, 7, 'two words', '**x**', 'a'.repeat(300)]) assert.equal(readAnswer(reply(odd)).model, undefined);
});

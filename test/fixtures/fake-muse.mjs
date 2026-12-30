#!/usr/bin/env node
// A stand-in for Muse Code. Its messages follow the protocol Muse Code 1.5.5 describes (`muse serve`), not a recorded answer: nobody here has signed in to it.
// FAKE_MODE picks the behaviour. FAKE_SEEN is a file that gets everything it was sent.
import { appendFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2), mode = process.env.FAKE_MODE ?? 'echo';
if (process.env.FAKE_STARTED) writeFileSync(process.env.FAKE_STARTED, 'started');
if (args[0] === '--version') { console.log('Muse Code 0.0.0 stand-in'); process.exit(0); }
if (args[0] === 'usage') {
  // As recorded from 1.5.5 signed out, and as documented for an API key.
  if (mode === 'signed-out') { console.error('muse usage: not logged in: run `muse login` first'); process.exit(1); }
  console.log('{"schemaVersion":1,"allowance":null,"reason":"api_key","hint":null}'); process.exit(0);
}
if (args[0] === 'exec') { console.log('made-up-model\nmade-up-model-fast'); process.exit(0); }
const emit = it => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...it }) + '\n');
const say = (method, params) => emit({ method, params });
const item = (method, it) => say(`item/${method}`, { sessionId: 's', item: { revision: 1, ...it } });
const message = (text, more = {}) => { item('started', { itemId: 'm1', kind: 'agentMessage', status: 'inProgress', messagePhase: 'finalAnswer' }); item('completed', { itemId: 'm1', kind: 'agentMessage', status: 'completed', messagePhase: 'finalAnswer', text, ...more }); };
const done = more => say('turn/completed', { sessionId: 's', terminal: 'completed', finishReason: 'stop', ...more });
const note = text => { if (process.env.FAKE_SEEN) appendFileSync(process.env.FAKE_SEEN, text); };
if (process.env.FAKE_PIDS) writeFileSync(process.env.FAKE_PIDS, String(process.pid));
let step = 0;
const lines = createInterface({ input: process.stdin });
lines.on('close', () => { note('[closed]\n'); if (mode !== 'lingers') process.exit(0); });
lines.on('line', line => {
  note(line + '\n');
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    if (mode === 'silent') return;
    if (mode === 'early-end') process.exit(0);
    if (mode === 'refuses') { emit({ id, error: { code: -32600, message: 'Too old. token=abc123secret' } }); return; }
    emit({ id, result: { serverInfo: { name: 'stand-in' } } });
    // Neither of these is the reply it waits for.
    say('skill/changed', {}); emit({ id: 7, result: {} });
    return;
  }
  if (method === 'initialized') { step = 1; return; }
  if (method === 'session/start') {
    if (step !== 1 || params.approvalMode !== 'denyUnmatched') { emit({ id, error: { code: -32600, message: 'wrong start' } }); return; }
    step = 2; emit({ id, result: { sessionId: mode === 'wrong-session' ? 'another' : params.sessionId } }); say('session/started', { sessionId: params.sessionId }); return;
  }
  if (method !== 'turn/start' || step !== 2) { emit({ id, error: { code: -32020, message: 'sessionNotFound' } }); return; }
  step = 3;
  emit({ id, result: { turnId: 't', startedNewTurn: true } });
  const prompt = params.input[0].text;
  if (mode === 'echo') { message(JSON.stringify({ prompt, args, folder: readdirSync('.'), cwd: process.cwd() })); done(); }
  if (mode === 'pieces' || mode === 'cut-off' || mode === 'lingers') {
    item('started', { itemId: 'c', kind: 'agentMessage', status: 'inProgress', messagePhase: 'commentary' });
    say('item/delta', { itemId: 'c', field: 'text', delta: 'Let me think.' });
    item('started', { itemId: 'm', kind: 'agentMessage', status: 'inProgress', messagePhase: 'finalAnswer' });
    for (const delta of ['Half ', 'of it']) say('item/delta', { itemId: 'm', field: 'text', delta });
    if (mode === 'cut-off') process.exit(0);
    say('item/delta', { itemId: 'm', field: 'text', delta: ', and the rest.' });
    done();
    if (mode === 'lingers') { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
  }
  if (mode === 'too-long') { message('Half'); done({ finishReason: 'length' }); }
  if (mode === 'truncated') { message('Half', { truncated: true }); done(); }
  if (mode === 'fails') { message('Half'); say('turn/completed', { terminal: 'failed', error: { kind: 'rateLimited', message: 'Out of credit. token=abc123secret' } }); }
  if (mode === 'late-sign-out') say('turn/completed', { terminal: 'failed', error: { kind: 'authRequired', message: 'not logged in: run /login to add an API key' } });
  if (mode === 'waits') { item('started', { itemId: 'm', kind: 'agentMessage', status: 'inProgress' }); say('item/delta', { itemId: 'm', field: 'text', delta: 'so far' }); setInterval(() => {}, 1000); }
  // A tool that is refused did nothing. One that worked must end the run.
  if (mode === 'refused-tool') { item('started', { itemId: 'x', kind: 'toolCall', tool: 'bash', status: 'inProgress' }); item('completed', { itemId: 'x', kind: 'toolCall', tool: 'bash', status: 'rejected' }); message('Without it, then.'); done(); }
  if (mode === 'uses-tool') { item('completed', { itemId: 'x', kind: 'toolCall', tool: 'read_file', status: 'completed' }); message('I read it.'); done(); setInterval(() => {}, 1000); }
  if (mode === 'searches') { item('started', { itemId: 'x', kind: 'webSearch', status: 'inProgress' }); setInterval(() => {}, 1000); }
  if (mode === 'asks-permission') { emit({ id: 'a1', method: 'approval/request', params: { tool: 'bash' } }); setInterval(() => {}, 1000); }
  if (mode === 'asks-back') { say('userInput/requested', { questions: ['Which one?'] }); setInterval(() => {}, 1000); }
  if (mode === 'asks-other') { emit({ id: 'a1', method: 'client/readFile', params: { path: '/etc/hosts' } }); setInterval(() => {}, 1000); }
  if (mode === 'talks-on') { message('Whole.'); done(); emit({ id: 1, result: {} }); emit({ id: 2, result: {} }); message('Something else'); }
});

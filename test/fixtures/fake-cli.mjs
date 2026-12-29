#!/usr/bin/env node
// A stand-in for a provider tool. It speaks the Codex event format. FAKE_MODE picks the behaviour.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2), mode = process.env.FAKE_MODE ?? 'echo';
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
const answer = text => { emit({ type: 'item.completed', item: { type: 'agent_message', text } }); };
const done = () => emit({ type: 'turn.completed', usage: {} });
const forever = () => setInterval(() => {}, 1000);
if (args[0] === '--version') { console.log('codex-cli 0.0.0 stand-in'); process.exit(0); }
if (args[0] === 'login' || args[1] === 'status') { if (process.env.FAKE_AUTH) { writeFileSync(process.env.FAKE_AUTH, ''); await new Promise(r => setTimeout(r, 600)); } console.log(mode === 'signed-out' ? 'Not logged in' : 'Logged in'); process.exit(mode === 'signed-out' ? 1 : 0); }
let prompt = '';
if (mode !== 'no-read') for await (const chunk of process.stdin) prompt += chunk;
emit({ type: 'thread.started', thread_id: 'fake-1' });
if (mode === 'echo') { answer(JSON.stringify({ prompt, args })); done(); }
if (mode === 'reconnect') { emit({ type: 'error', message: 'Reconnecting... 1/5' }); answer('fine'); done(); }
if (mode === 'lingers') { answer('kept'); done(); process.on('SIGTERM', () => {}); forever(); }
if (mode === 'no-end') answer('half an ans');
if (mode === 'empty') done();
if (mode === 'remark') { emit({ type: 'item.completed', item: { type: 'agent_message', phase: 'commentary', text: 'Still working.' } }); done(); }
if (mode === 'no-newline') { answer('Yes'); process.stdout.write('{"type":"turn.completed"}'); }
if (mode === 'odd-claude') { emit({ type: 'assistant', message: { content: 'not a list' } }); emit({ type: 'assistant', message: { content: [null, { type: 'text', text: {} }] } }); emit({ type: 'result', is_error: false }); }
if (mode === 'offline') { emit({ type: 'error', code: 'network_error', error: 'Lost connection' }); process.exit(1); }
if (mode === 'silent') { writeFileSync(process.env.FAKE_PIDS, String(process.pid)); forever(); }
if (mode === 'crash') { answer('part'); console.error('boom token=abc123secret'); process.exit(7); }
if (mode === 'no-read') { answer('early'); done(); }
if (mode === 'garbage') { process.stdout.write('not json\n{"type":\n[1]\n{"type":"item.completed","item":null}\n'); answer('ok'); done(); }
if (mode === 'split') {
  const bytes = Buffer.from(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'café 🌊 été' } }) + '\n' + JSON.stringify({ type: 'turn.completed' }));
  for (const byte of bytes) { process.stdout.write(Buffer.from([byte])); if (byte > 127) await new Promise(r => setTimeout(r, 3)); }
}
if (mode === 'flood') { process.on('SIGINT', () => process.exit(1)); const c = 'x'.repeat(1 << 20); setInterval(() => process.stdout.write(c), 1); }
if (mode === 'stubborn') {
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => {});
  const helper = spawn(process.execPath, ['-e', "for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>{});setInterval(()=>{},1e3)"], { stdio: 'inherit' });
  writeFileSync(process.env.FAKE_PIDS, `${process.pid} ${helper.pid}`);
  answer('so far'); forever();
}

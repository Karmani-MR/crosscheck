#!/usr/bin/env node
// A stand-in for a provider tool. It speaks the Codex event format. FAKE_MODE picks the behaviour.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2), mode = process.env.FAKE_MODE ?? 'echo';
// For any tool: keeps the very bytes of the question, and says nothing.
if (mode === 'bytes' && args[1] !== 'status') { const all = []; for await (const chunk of process.stdin) all.push(chunk); writeFileSync(process.env.FAKE_PIDS, Buffer.concat(all)); process.exit(0); }
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
const answer = text => { emit({ type: 'item.completed', item: { type: 'agent_message', text } }); };
const done = () => emit({ type: 'turn.completed', usage: {} });
const forever = () => setInterval(() => {}, 1000);
if (mode === 'slow-sign-in' && args[1] === 'status') { writeFileSync(process.env.FAKE_PIDS, String(process.pid)); await new Promise(r => setTimeout(r, Number(process.env.FAKE_SIGN_IN_MS ?? 12000))); }
if (args[0] === '--version') { console.log('codex-cli 0.0.0 stand-in'); process.exit(0); }
if (args[0] === 'login' || args[1] === 'status') { console.log(mode === 'signed-out' ? 'Not logged in' : 'Logged in'); process.exit(mode === 'signed-out' ? 1 : 0); }
let prompt = '';
if (mode !== 'no-read') for await (const chunk of process.stdin.setEncoding('utf8')) prompt += chunk;
if (process.env.FAKE_ASKED) writeFileSync(process.env.FAKE_ASKED, prompt);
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
if (mode === 'flood') { process.on('SIGINT', () => process.exit(1)); const c = 'x'.repeat(1 << 20); const more = () => process.stdout.write(c, more); more(); }
if (mode === 'lines') { process.on('SIGINT', () => process.exit(1)); answer('so far'); const c = '{"type":"x"}\n'.repeat(1 << 16); const more = () => process.stdout.write(c, more); more(); }
if (mode === 'long') { answer('x'.repeat(600000)); done(); }
if (mode === 'blocks') {
  // The Perplexity event format: one answer in many blocks, then the last one again.
  const block = i => ({ type: 'item.updated', item: { id: `b${i}`, kind: 'answer_markdown', markdown: `${i} ${'words '.repeat(5)}` } });
  process.stdout.write(Array.from({ length: 12000 }, (_, i) => JSON.stringify(block(i)) + '\n').join(''));
  emit(block(11999)); done();
}
// One Perplexity answer in many blocks, or one block that is sent again as it grows.
if (mode === 'pieces' || mode === 'grows') {
  const words = Array.from({ length: 40 }, (_, i) => `Kayak ${i}.`);
  for (let i = 0; i < 40; i++) {
    emit({ type: 'item.updated', item: { id: mode === 'pieces' ? `b${i}` : 'b', kind: 'answer_markdown', markdown: mode === 'pieces' ? words[i] : words.slice(0, i + 1).join(' ') } });
    await new Promise(r => setTimeout(r, 15));
  }
  done();
}
if (mode === 'one line') { answer(Array.from({ length: 40000 }, (_, i) => `kayak${i}`).join(' ')); done(); }
if (mode === 'much') { process.stdout.write('{"type":"x"}\n'.repeat(2 << 20)); answer('Yes'); done(); }
if (mode === 'pause') {
  // Stops for longer than the time between two looks, in the middle of a character.
  const bytes = Buffer.from(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Boat 🌊 ready' } }) + '\n'), cut = bytes.indexOf(0xf0) + 2;
  process.stdout.write(bytes.subarray(0, cut)); await new Promise(r => setTimeout(r, 400)); process.stdout.write(bytes.subarray(cut)); done();
}
if (mode === 'half') { answer('so far'); process.stdout.write('{"type":"item.comp'); writeFileSync(process.env.FAKE_PIDS, String(process.pid)); forever(); }
if (mode === 'afterthought') { emit({ type: 'result', subtype: 'success', is_error: false, result: 'The answer' }); emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'Something else' }] } }); }
if (mode === 'stubborn') {
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => {});
  const helper = spawn(process.execPath, ['-e', "for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>{});setInterval(()=>{},1e3)"], { stdio: 'inherit' });
  writeFileSync(process.env.FAKE_PIDS, `${process.pid} ${helper.pid}`);
  answer('so far'); forever();
}

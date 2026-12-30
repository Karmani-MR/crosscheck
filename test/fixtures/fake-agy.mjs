#!/usr/bin/env node
// A stand-in for Antigravity's `agy`. Answers follow https://antigravity.google/docs/cli/headless/ and are not recorded: nobody here has signed in to it.
// What it says when signed out was recorded from 1.6.5. FAKE_MODE picks the behaviour.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2), mode = process.env.FAKE_MODE ?? 'echo', out = mode === 'signed-out';
const quit = (code, text, error = '') => { if (text) console.log(text); if (error) console.error(error); process.exit(code); };
if (args[0] === '--version') quit(0, '1.6.5');
if (args[0] === 'login' && args[1] === '--help') quit(0, mode === 'other-tool' ? 'Usage: agy login' : 'Usage: antigravity login [flags]\n\nSign in to your account');
if (args[0] === 'login') quit(out ? 1 : 0, '', out ? "Error: not signed in; run 'antigravity login' to sign in" : '');
if (args[0] === 'models') quit(out ? 1 : 0, out ? '' : 'gemini-made-up-high   Gemini Made-up (High)\ngemini-made-up-low    Gemini Made-up (Low)', out ? 'Error: Please sign in to view available models.' : '');
if (process.env.FAKE_PIDS) writeFileSync(process.env.FAKE_PIDS, String(process.pid));
let sent = '';
for await (const chunk of process.stdin) sent += chunk;
const emit = it => process.stdout.write(JSON.stringify(it) + '\n');
const step = (step_index, step_type, state, more = {}) => emit({ event: 'step_update', step_update: { step_index, step_type, state, ...more } });
const say = (text, index = 1) => step(index, 'agent_response', 'IN_PROGRESS', { text_delta: text });
const result = (status, more = {}) => emit({ event: 'result', result: { status, ...more } });
const tool = (state, more = {}) => step(2, 'tool', state, { tool_name: 'read_file', tool_info: { name: 'read_file', parameters: {}, ...more } });
const file = '.agents/agents/crosscheck.md', settings = JSON.parse(args[args.indexOf('--settings') + 1]);
const agent = mode === 'wrong-agent' || !existsSync(file) ? 'default' : args[args.indexOf('--agent') + 1];
if (mode !== 'no-start') emit({ event: 'init', init: { cwd: process.cwd(), tools: ['read_file', 'run_command'], permission_mode: mode === 'wrong-mode' ? 'request-review' : settings.toolPermission, agent } });
const forever = () => setInterval(() => {}, 1000);
if (mode === 'echo') { const text = JSON.stringify({ sent, args, folder: readdirSync('.', { recursive: true }).sort(), agent: readFileSync(file, 'utf8') }); say(text); result('SUCCESS', { response: text }); }
if (mode === 'pieces') { say('Half of it'); say(', and the rest.'); result('SUCCESS'); }
if (mode === 'talks-on') { say('Whole.'); result('SUCCESS', { response: 'Whole.' }); say('More.', 3); result('SUCCESS', { response: 'Other.' }); process.on('SIGTERM', () => {}); forever(); }
if (mode === 'no-start' || mode === 'wrong-agent' || mode === 'wrong-mode') { say('Taken?'); result('SUCCESS', { response: 'Taken?' }); forever(); }
if (mode === 'empty') result('SUCCESS', { response: '' });
if (mode === 'cut-off') say('Half of it');
if (mode === 'fails') { say('Half'); result('ERROR', { error: 'Out of quota. token=abc123secret' }); process.exitCode = 1; }
if (mode === 'canceled') { say('Half'); result('CANCELED'); }
if (out) { result('ERROR', { error: 'authentication failed or timed out' }); quit(1, '', "Error: authentication required. Run 'antigravity' to log in, then retry."); }
if (mode === 'uses-tool') { tool('IN_PROGRESS'); tool('DONE', { output: 'x' }); say('I read it.', 3); forever(); }
if (mode === 'open-tool') { tool('IN_PROGRESS'); say('I read it.', 3); result('SUCCESS', { response: 'I read it.' }); forever(); }
if (mode === 'sub-agent') { step(2, 'other', 'IN_PROGRESS', { subagent_info: { name: 'helper' } }); forever(); }
if (mode === 'refused-tool') { tool('IN_PROGRESS'); tool('DONE', { error: 'denied by permissions' }); say('Without it, then.', 3); result('SUCCESS', { response: 'Without it, then.' }); }
if (mode === 'asks') { tool('WAITING'); result('WAITING'); forever(); }
if (mode === 'waits') { say('so far'); process.on('SIGINT', () => {}); process.on('SIGTERM', () => {}); forever(); }

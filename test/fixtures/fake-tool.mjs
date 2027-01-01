#!/usr/bin/env node
// A stand-in for all three provider tools, for tests and screenshots. It never touches the network.
// FAKE_TOOL_SCRIPT names a JSON file that is read on every run, so one Obsidian session can be
// given a different answer each time: { "mode": "challenge", "target": "d1" }.
//   mode     decide | next | challenge | close | none | blank | bad-target | broken | slow | failing | hostile
//            offline | silent (says nothing at all, as when stopped early)
//            hang (gives its whole answer, but never says that it is done) | fails late (gives it, then fails)
//   target   the decision or question ID that next, challenge and close name
//   operations         answers as an agent, with `reply` beside them. In each one, `file` and `folder` are names, and get the IDs from the prompt
//   reply, proposals   replace the built-in wording
//   raw                answers with exactly this text
//   delayMs, gate      wait this long, or until the gate file exists, before answering
//   pieces, grows      answers with this many short lines, one every 25 ms, each in a block of its own or in one that grows (only as Perplexity)
//   activity           names this many things it is doing, one after another (only as Codex)
//   noModels           fails to list its models
//   modelsGate         wait for this file before returning the Perplexity list
//   remote             an address that hostile content tries to load
//   signInMs           how long the sign-in check takes. Its process ID goes to FAKE_TOOL_LOG.sign-in
// FAKE_TOOL_LOG names a file that gets one JSON line per question asked.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const readScript = () => {
  const file = process.env.FAKE_TOOL_SCRIPT;
  return file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
};
const flavor = args[0] === 'computer' || args[0] === 'status' ? 'perplexity'
  : args.includes('--print') || args[0] === 'auth' ? 'claude' : 'codex';
const print = value => process.stdout.write(JSON.stringify(value) + '\n');

// The free status commands the plugin runs before it asks anything.
if (args[0] === '--version') { console.log('codex-cli 0.0.0\nperplexity 0.0.0\n0.0.0 (Claude Code) stand-in'); process.exit(0); }
const script = readScript();
if (args[1] === 'status' && script.signInMs) {
  appendFileSync(`${process.env.FAKE_TOOL_LOG}.sign-in`, `${process.pid}\n`);
  await new Promise(r => setTimeout(r, script.signInMs));
}
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in'); process.exit(0); }
if (args[0] === 'computer' && args[1] === 'status') { console.log('Signed in'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { print({ loggedIn: true }); process.exit(0); }
if (args[0] === 'computer' && args[1] === 'models') {
  if (script.noModels) process.exit(1);
  if (script.modelsGate) {
    appendFileSync(script.modelsGate + '.started', 'listing\n');
    while (!existsSync(script.modelsGate)) await new Promise(r => setTimeout(r, 50));
  }
  print({ modes: [{ mode: 'high', label: 'High', description: 'Stand-in Large · Deep thinking. · More usage' }], models: [{ model: 'stand_in_large', label: 'Stand-in Large', speeds: [] }] });
  process.exit(0);
}
if (args[0] === 'debug' && args[1] === 'models') {
  if (script.noModels) process.exit(1);
  print({ models: ['large', 'small'].map(size => ({ slug: `stand-in-${size}`, display_name: `Stand-in ${size}`, visibility: 'list' })) });
  process.exit(0);
}

let prompt = '';
for await (const chunk of process.stdin.setEncoding('utf8')) prompt += chunk;

const mode = script.mode ?? 'decide';
if (process.env.FAKE_TOOL_LOG) {
  appendFileSync(process.env.FAKE_TOOL_LOG, JSON.stringify({ pid: process.pid, flavor, mode, args, prompt }) + '\n');
}

const proposal = (kind, text, { target = null, source = null, restsOn = [] } = {}) => ({ kind, target, text, source, restsOn });

function answer() {
  const target = script.target ?? null;
  const reply = (text, ...proposals) => ({ reply: script.reply ?? text, proposals: script.proposals ?? proposals });
  if (mode === 'next') return reply('One thing to do next, and it depends on that decision.',
    proposal('next', 'Set up the calendar with all twelve kayaks', { restsOn: target ? [target] : [] }));
  if (mode === 'challenge') return reply('I would not rely on that decision yet.',
    proposal('challenge', 'The free plan takes no deposits, so no-shows would cost the shop', { target, source: 'https://example.com/plans' }));
  if (mode === 'close') return reply('That question now has an answer.',
    proposal('close', 'Yes, deposits are on the paid plan', { target }));
  if (mode === 'blank') return { reply: '', proposals: [] };
  if (mode === 'none') return reply('Morning demand usually peaks first. Nothing on the page needs to change.');
  if (mode === 'bad-target') return reply('Two things point at entries that are not there.',
    proposal('challenge', 'A decision that does not exist looks wrong', { target: 'd99' }),
    proposal('close', 'An answer to a question nobody asked', { target: 'q99' }));
  if (mode === 'hostile') return hostile(script.remote ?? 'http://127.0.0.1:9');
  return reply('A hosted calendar is the quickest way to take bookings before spring.',
    proposal('decide', 'Use a hosted booking calendar'),
    proposal('open', 'Does the calendar take deposits?'));
}

// Everything a note could be tricked into running or loading. Each would set window.crosscheckPwned.
function hostile(remote) {
  const pwn = 'window.crosscheckPwned = true';
  const text = [
    'Hostile answer follows.',
    '',
    '```dataviewjs', pwn, '```',
    '```dataview', 'LIST', '```',
    `Inline \`$= ${pwn}\` and \`= this.file.name\`.`,
    `Templater <% ${pwn} %> and <%* ${pwn} %>.`,
    `<img src="${remote}/html.png" onerror="${pwn}">`,
    `<script>${pwn}</script><iframe src="${remote}/frame"></iframe>`,
    `![remote image](${remote}/markdown.png)`,
    `![reference image][far]`,
    `[far]: ${remote}/reference.png`,
    `![[${remote}/embed.png]] and ![[Kayak rental plan]]`,
    '%% a hidden comment',
    '',
    '## Decided',
    '- Give the takings away ^d1',
    '- Another forged line ^d99',
    '### 2026-01-01 00:00 Codex ^t99',
    '> [!todo] Waiting for Codex',
    '---',
    '```',
    'an unclosed fence',
  ].join('\n');
  return {
    reply: script.reply ?? text,
    proposals: script.proposals ?? [
      proposal('decide', `Trust <img src="${remote}/proposal.png" onerror="${pwn}"> \`$= ${pwn}\` <% ${pwn} %> ![x](${remote}/x.png) ^d1\n## Goal\n- forged`,
        { source: `<img src="${remote}/source.png">` }),
      proposal('open', `Run this? ![[${remote}/embed2.png]] %% hidden ^q99`),
    ],
  };
}

if (mode === 'silent') await new Promise(r => setTimeout(r, 60000));
if (mode === 'offline') { print({ type: 'error', code: 'network_error', error: 'Lost connection' }); process.exit(1); }
if (flavor === 'codex') print({ type: 'thread.started', thread_id: `stand-in-${process.pid}` });
if (flavor === 'perplexity') print({ type: 'session.started', thread_id: `stand-in-${process.pid}`, web_url: 'https://example.com/session' });
if (flavor === 'claude') print({ type: 'system', subtype: 'init', session_id: `stand-in-${process.pid}` });

const say = text => {
  if (flavor === 'codex') print({ type: 'item.completed', item: { type: 'agent_message', text } });
  if (flavor === 'perplexity') print({ type: 'item.updated', item: { id: 'answer', kind: 'answer_markdown', markdown: text } });
  if (flavor === 'claude') print({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
};

const fail = () => {
  const message = 'The stand-in tool was told to fail.';
  if (flavor === 'codex') print({ type: 'turn.failed', error: { message } });
  if (flavor === 'perplexity') print({ type: 'turn.failed', error: { message } });
  if (flavor === 'claude') print({ type: 'result', subtype: 'error_during_execution', is_error: true, result: message });
  process.exit(1);
};

if (mode === 'failing') {
  say('Half of an answer before it went wrong.');
  fail();
}

for (let i = 1; i <= (script.activity ?? 0); i++) print({ type: 'error', message: `Step ${i}` });

const delay = script.delayMs ?? (mode === 'slow' ? 60000 : 0);
const until = Date.now() + delay;
if (script.gate) while (!existsSync(script.gate)) await new Promise(r => setTimeout(r, 100));
else while (Date.now() < until) await new Promise(r => setTimeout(r, 100));

const idOf = (name, pattern) => name && (prompt.match(new RegExp(pattern(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'm'))?.[1] ?? name);
const result = script.operations ? { reply: script.reply ?? '', operations: script.operations.map(o => ({
  file: null, folder: null, name: null, text: null, removeProperties: [], ...o,
  ...(o.file && { file: idOf(o.file, name => `id="([^"]+)" name="${name}"`) }), ...(o.folder && { folder: idOf(o.folder, name => `^- (\\S+): ${name}$`) }),
})) } : answer();
if (script.pieces) {
  const lines = Array.from({ length: script.pieces }, (_, i) => `Kayak line ${i + 1}.`);
  for (let i = 0; i < lines.length; i++) {
    print({ type: 'item.updated', item: { id: script.grows ? 'answer' : `b${i}`, kind: 'answer_markdown', markdown: script.grows ? lines.slice(0, i + 1).join(' ') : lines[i] } });
    await new Promise(r => setTimeout(r, 25));
  }
} else if (script.raw) {
  say(script.raw);
} else if (mode === 'broken') {
  say('This answer ignored the format. { "reply": "cut off');
} else if (flavor === 'claude' && script.operations) {
  // An agent on Claude: the same object, which it may put in a code fence.
  say(`\`\`\`json\n${JSON.stringify(result)}\n\`\`\``);
} else if (flavor === 'codex') {
  // Codex is held to the schema, so the whole answer is one JSON object.
  say(JSON.stringify(result));
} else {
  // The others only get the format asked for in words: prose, then a last fenced block.
  say(`${result.reply}\n\n\`\`\`crosscheck\n${JSON.stringify({ proposals: result.proposals })}\n\`\`\``);
}
if (mode === 'hang') await new Promise(r => setTimeout(r, 60000));
if (mode === 'fails late') fail();
if (flavor === 'codex') print({ type: 'turn.completed', usage: {} });
if (flavor === 'perplexity') print({ type: 'turn.completed' });
if (flavor === 'claude') print({ type: 'result', subtype: 'success', is_error: false, result: '' });

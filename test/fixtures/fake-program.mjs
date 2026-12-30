#!/usr/bin/env node
// A stand-in for a command-line program that a user adds. It prints plain text and knows nothing about Crosscheck.
// Its first argument says what it does. `ask` also writes one JSON line per question to FAKE_TOOL_LOG.
import { appendFileSync, readdirSync } from 'node:fs';

const [mode, ...args] = process.argv.slice(2);
let prompt = '';
for await (const chunk of process.stdin.setEncoding('utf8')) prompt += chunk;

const wait = ms => new Promise(r => setTimeout(r, ms));
const proposals = [{ kind: 'decide', target: null, text: 'Use a hosted booking calendar', source: null, restsOn: [] }];
if (mode === 'echo') console.log(JSON.stringify({ args, prompt, folder: readdirSync('.') }));
if (mode === 'ask') {
  if (process.env.FAKE_TOOL_LOG) appendFileSync(process.env.FAKE_TOOL_LOG, JSON.stringify({ flavor: 'added', args, prompt }) + '\n');
  console.log(`An added program answers.\n\n\`\`\`crosscheck\n${JSON.stringify({ proposals })}\n\`\`\``);
}
if (mode === 'colour') process.stdout.write('\u001b]0;title\u0007\u001b[1;32mGreen\u001b[0m\r\nand plain\n');
if (mode === 'fails') { console.log('Half of an'); console.error('Out of credit. sk-abc123secretabc123secret'); process.exit(3); }
if (mode === 'code 124') { console.log('Half'); process.exit(124); }
if (mode === 'killed') { process.stdout.write('Half', () => process.kill(process.pid, 'SIGKILL')); await wait(5000); }
if (mode === 'quiet') process.exit(0);
if (mode === 'slow') { console.log('Half of an'); await wait(60000); }
if (mode === 'flood') { for (;;) if (!process.stdout.write('x'.repeat(65536))) await wait(1); }
if (mode === 'big') process.stdout.write('é'.repeat(Number(args[0])));

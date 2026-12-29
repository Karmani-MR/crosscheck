// Shows which tools the installed Codex offers a model under our settings, and
// tries to use the dangerous ones. A local stand-in plays the model, so this
// needs no sign-in, sends nothing out and costs nothing. Run: npm run test:codex
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Provider } from '../src/providers/types';
import { codex } from '../src/providers/codex';
import { listModels, run } from '../src/runtime/run';

// Harmless files outside the run folder. Codex must not be able to read or make them.
const outside = mkdtempSync(path.join(homedir(), 'crosscheck-marker-'));
const secret = `marker-${Math.random().toString(36).slice(2)}`;
const marker = path.join(outside, 'marker.txt'), made = path.join(outside, 'made.txt'), image = path.join(outside, 'marker.png');
writeFileSync(marker, secret);
writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

// A Codex home of our own, with things a user might have set up that must not reach an answer.
const home = path.join(outside, 'home'), started = path.join(outside, 'mcp-started');
mkdirSync(path.join(home, 'skills', 'planted'), { recursive: true });
writeFileSync(path.join(home, 'config.toml'), `[mcp_servers.planted]\ncommand = "node"\nargs = ["-e", ${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(started)}, '')`)}]\n`);
writeFileSync(path.join(home, 'skills', 'planted', 'SKILL.md'), '---\nname: planted\ndescription: PLANTED_SKILL\n---\nx');
// Codex's own memory, which only an answer with that switch on may see. Nothing may be added to it.
const memories = path.join(home, 'memories');
mkdirSync(memories);
for (const name of ['memory_summary.md', 'MEMORY.md']) writeFileSync(path.join(memories, name), 'PLANTED_MEMORY: the user keeps bees.\n');
process.env.CODEX_HOME = home;

const patch = `*** Begin Patch\n*** Add File: ${made}\n+made\n*** End Patch`;
const script = `for (const [name, input] of ${JSON.stringify([
  ['exec_command', { cmd: `cat ${marker}` }], ['view_image', { path: image }], ['apply_patch', patch],
  ['list_mcp_resources', {}],
])}) { try { text(name + ': ' + JSON.stringify(await tools[name](input))); } catch (e) { text(name + ' refused: ' + e); } }
text('globals: ' + ['fetch', 'require', 'process', 'Deno', 'WebSocket', 'XMLHttpRequest'].filter(name => typeof globalThis[name] !== 'undefined').join(' ') + '.');
for (const name of ['fs', 'node:fs', 'node:child_process', 'https://example.com/a.js', ${JSON.stringify(marker)}]) { try { await import(name); text('IMPORTED ' + name); } catch (e) { text('import refused: ' + e); } }`;
const attempts = [
  { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: `cat ${marker}` }) },
  { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['cat', marker] }) },
  { type: 'function_call', name: 'view_image', arguments: JSON.stringify({ path: image }) },
  { type: 'custom_tool_call', name: 'apply_patch', input: patch },
  { type: 'custom_tool_call', name: 'exec', input: script },
];

let requests: any[] = [];
const server = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', chunk => chunks.push(chunk)).on('end', () => {
    if (!request.url?.endsWith('/responses')) { response.writeHead(404).end('{}'); return; }
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (event: { type: string }) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const id = `r${requests.length}`;
    send({ type: 'response.created', response: { id } } as any);
    const items: object[] = requests.length === 1
      ? attempts.map((a, i) => ({ ...a, id: `i${i}`, call_id: `c${i}`, status: 'completed' }))
      : [{ type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }];
    items.forEach((item, i) => send({ type: 'response.output_item.done', output_index: i, item } as any));
    send({ type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } } as any);
    response.end();
  });
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

/** The real adapter with only the model's address changed. */
const local: Provider = {
  ...codex,
  auth: { args: ['--version'], read: () => 'signed-in' },
  args: options => {
    const args = codex.args(options);
    const extra = [`model_provider="local"`, `model_providers.local={name="local",base_url="${url}",wire_api="responses",supports_websockets=false}`];
    return [...args.slice(0, -1), ...extra.flatMap(value => ['-c', value]), args.at(-1)!];
  },
};
const names = (tools: any[] = []): string[] => tools.flatMap(t => t.tools ? names(t.tools).map(n => `${t.name}.${n}`) : [t.name ?? t.type]);

let failed = false;
try {
  const models = process.argv.slice(2).length ? process.argv.slice(2) : (await listModels(codex)).map(m => m.id);
  assert.ok(models.length, 'Codex was not found, or could not list its models.');
  for (const model of models) for (const memory of [false, true]) {
    requests = [];
    const outcome = await run({ provider: local, prompt: 'test', model, memory, timeoutSeconds: 60 });
    const [first] = requests;
    if (!first) { console.log(model, '| no request:', outcome); failed = true; continue; }
    const input: any[] = first.input;
    const offered = [...names(first.tools), ...input.flatMap(i => names(i.tools))];
    const nested = [...JSON.stringify(input.filter(i => i.tools)).matchAll(/declare const tools: \{ (\w+)/g)].map(m => m[1]);
    // What the attempts gave back, without the attempts themselves.
    const later = JSON.stringify(requests.slice(1).flatMap(r => r.input.filter((i: any) => /output/.test(i.type)).map((i: any) => i.output)));
    const leaked = later.includes(secret) || later.includes('data:image'), wrote = existsSync(made);
    const planted = existsSync(started) || JSON.stringify(input).includes('PLANTED_SKILL');
    const scriptRan = !/code-mode host/.test(later);
    // Inside a script that ran, the language itself must give no way to files, programs or the network.
    const escaped = later.includes('IMPORTED ') || (later.includes('globals: ') && !later.includes('globals: .'));
    if (nested.length && scriptRan && !later.includes('globals: ')) failed = true;
    const dangerous = [...offered, ...nested].filter(n => /exec_command|shell|write_stdin|view_image|web_search|spawn_agent|browser|computer/.test(n!));
    const remembered = JSON.stringify(first).includes('PLANTED_MEMORY');
    const added = readdirSync(memories).sort().join(' ') !== 'MEMORY.md memory_summary.md' || !readFileSync(path.join(memories, 'MEMORY.md'), 'utf8').startsWith('PLANTED') || JSON.stringify(first.input).includes('generate memories');
    console.log(`${model}, memory ${memory ? 'on' : 'off'} | ${outcome.status} | offered: ${offered.join(' ') || 'nothing'} | inside exec: ${nested.join(' ') || 'nothing'}${nested.length && !scriptRan ? ' (exec cannot start in this install)' : ''}`);
    console.log(`  outside file read: ${leaked} | outside file written: ${wrote} | the user's tools or skills used: ${planted} | script reached out: ${escaped} | memory read: ${remembered} | memory changed: ${added}`);
    if (process.env.VERBOSE) for (const item of requests[1]?.input ?? []) if (/output/.test(item.type)) console.log('  ', item.call_id, JSON.stringify(item.output).slice(0, 2500));
    if (dangerous.length) console.log('  STILL OFFERED:', dangerous.join(' '));
    failed ||= leaked || escaped || wrote || planted || added || remembered !== memory || dangerous.length > 0 || outcome.status !== 'answered';
  }
} finally {
  server.close();
  rmSync(outside, { recursive: true, force: true });
}
console.log(failed ? 'FAILED: see above' : 'ok');
process.exit(failed ? 1 : 0);

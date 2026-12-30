// Who may be asked for a draft, when, and with what. Through the real process code, with a stand-in for each tool.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import base, { type TestContext } from 'node:test';
import { NO_NAME, namesOf, withoutNames } from '../src/app/agent-draft';
import { AgentDrafter } from '../src/app/agent-drafter';
import { AgentRuns } from '../src/app/agents';
import { providers } from '../src/providers';
import { ownAi } from '../src/providers/own';
import { run, type RunInput } from '../src/runtime/run';

const test = (name: string, work: (t: TestContext) => unknown) => base(name, { timeout: 60000 }, async t => { await work(t); });
const online = (name: string, url: string) => ({ kind: 'online' as const, name, url, key: { env: 'KEY' } });
const ADDED = [
  ownAi('own-00000001', { kind: 'program', name: 'My program', file: process.execPath, args: [] }), ownAi('own-00000002', { kind: 'server', name: 'My server', url: 'http://localhost:1234/v1' }),
  ownAi('own-00000003', online('Search', 'https://API.Perplexity.ai')), ownAi('own-00000004', online('Router', 'https://openrouter.ai/api/v1')), ownAi('own-00000005', online('Else', 'https://api.pplx.ai/v1')),
];
const NOW = { name: '', job: '', instructions: '' };
const good = { name: 'Trip notes', job: 'Tidy trips.', instructions: '- Never change a price.', note: '' };
const value = <T>(r: { ok: true; value: T } | { ok: false; message: string }): T => { assert.ok(r.ok, r.ok ? '' : r.message); return r.value; };
const refused = (r: { ok: boolean; message?: string }, message: RegExp) => { assert.equal(r.ok, false); assert.match(r.message!, message); };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** `say` is what the tool answers. Without it, the tool never does. */
function setup(t: TestContext, say?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'draft-')), tool = join(dir, 'tool'), sent = join(dir, 'sent');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(tool, `#!${process.execPath}
const { writeFileSync } = require('node:fs'), args = process.argv.slice(2), print = v => console.log(JSON.stringify(v));
if (args[0] === 'login') { console.log('Logged in'); process.exit(0); }
if (args[0] === 'auth') { print({ loggedIn: true }); process.exit(0); }
if (args[0] === 'computer' && args[1] === 'status') { console.log('Signed in'); process.exit(0); }
let text = ''; process.stdin.on('data', c => text += c).on('end', () => {
  writeFileSync(${JSON.stringify(sent)}, JSON.stringify({ args, text }));
  const say = ${JSON.stringify(say ?? null)};
  if (say === null) return setInterval(() => {}, 1000);
  if (args[0] === 'computer') { print({ type: 'session.started', thread_id: 't' }); print({ type: 'item.updated', item: { id: 'a', kind: 'answer_markdown', markdown: say } }); print({ type: 'turn.completed' }); }
  else if (args.includes('--print')) { print({ type: 'assistant', message: { content: [{ type: 'text', text: say }] } }); print({ type: 'result', subtype: 'success', is_error: false, result: '' }); }
  else { print({ type: 'item.completed', item: { type: 'agent_message', text: say } }); print({ type: 'turn.completed' }); }
});`);
  chmodSync(tool, 0o755);
  const world = { model: '', closed: false, tool }, inputs: RunInput[] = [];
  const ask = (input: RunInput) => { inputs.push(input); return run({ ...input, graceMs: 200 }); };
  const agents = new AgentRuns({ folder: () => dir, gate: () => ({ history: () => [], historyProblems: [] }) as never, tool: () => '', ask, tree: () => ({ folders: [], notes: [] }), closed: () => world.closed });
  const drafter = new AgentDrafter({
    ai: id => { const provider = [...providers, ...ADDED].find(p => p.id === id); return provider && { provider, file: world.tool, model: world.model }; },
    ask, explain: o => o.message + (o.mayStillBeRunning ? ' It may still be working in the cloud.' : ''), closed: () => world.closed, runs: agents,
  });
  value(agents.turnOn(true));
  const begun = async () => { for (let i = 0; i < 500; i++) { try { return JSON.parse(readFileSync(sent, 'utf8')); } catch { await wait(10); } } throw new Error('Never asked'); };
  return { world, inputs, agents, drafter, begun, plan: (provider = 'codex') => value(drafter.prepare({ provider, wish: 'Tidy trips', now: NOW, notHis: [] })) };
}

for (const { id } of providers) test(`${id} gets exactly the text on screen, without memory, and its answer comes back`, async t => {
  const s = setup(t, JSON.stringify(good)), plan = s.plan(id);
  assert.deepEqual(value(await s.drafter.write(plan, new AbortController())), { reply: good, ideas: [] });
  const sent = await s.begun();
  assert.ok(sent.text.includes(plan.text));
  if (id !== 'claude') assert.equal(sent.text.trim(), plan.text);
  assert.equal(s.inputs[0]!.memory, false);
  assert.equal(sent.args.some((a: string) => a.includes('reply.schema.json')), id === 'codex');
});

test('A broken answer, or one that wants more, gives nothing', async t => {
  for (const say of ['Sorry, no.', JSON.stringify({ ...good, enabled: true }), JSON.stringify({ ...good, folders: ['Trips'] })]) {
    const s = setup(t, say);
    refused(await s.drafter.write(s.plan(), new AbortController()), /nothing was filled in/);
  }
});

test('Nothing is sent without an AI, a wish or a model it needs', t => {
  const s = setup(t);
  refused(s.drafter.prepare({ provider: 'nobody', wish: 'x', now: NOW, notHis: [] }), /Choose an AI/);
  refused(s.drafter.prepare({ provider: 'codex', wish: ' ', now: NOW, notHis: [] }), /Say first/);
  refused(s.drafter.prepare({ provider: 'codex', wish: 'x'.repeat(4001), now: NOW, notHis: [] }), /too long/);
  s.world.model = '--bad';
  refused(s.drafter.prepare({ provider: 'codex', wish: 'x', now: NOW, notHis: [] }), /./);
  assert.equal(s.inputs.length, 0);
});

test('Suggested folders count only if the names were sent, and a list that is too long is not', async t => {
  const s = setup(t, JSON.stringify({ ...good, suggestedFolders: [{ path: 'Trips', access: 'read' }] })), ask = { provider: 'codex', wish: 'Tidy', now: NOW, notHis: [] };
  const plan = value(s.drafter.prepare({ ...ask, folders: ['Trips'] }));
  assert.match(plan.text, /"Trips"/);
  assert.deepEqual(value(await s.drafter.write(plan, new AbortController())).ideas, [{ path: 'Trips', access: 'read' }]);
  refused(await s.drafter.write(value(s.drafter.prepare(ask)), new AbortController()), /nothing was filled in/);
  refused(s.drafter.prepare({ ...ask, folders: Array.from({ length: 501 }, (_, i) => `f${i}`) }), /too many folders.*501/);
});

test('Perplexity, however it was set up, and added programs never get folder names, whoever asks', t => {
  const s = setup(t), ask = { wish: 'Look in Trips', now: NOW, notHis: [] }, last = { user: 'Sort it', note: 'Bookings may fit.' };
  const tools = /because Crosscheck cannot turn off all of its tools\.$/;
  for (const [provider, model, why] of [
    ['perplexity', '', /Not available for Perplexity, because Crosscheck cannot turn off all of its tools\.$/], ['own-00000001', '', /Not available for My program \(added\), because Crosscheck cannot limit what this program does\.$/],
    ['own-00000003', 'example', tools], ['own-00000004', 'perplexity/sonar-pro', tools], ['own-00000002', 'Sonar', tools], ['own-00000004', 'r1-1776', tools], ['own-00000004', 'r1_1776', tools], ['own-00000004', 'r11776', tools], ['own-00000005', 'example', tools],
    ...['openrouter/auto', 'openrouter/auto-code', '@preset/x', 'openai/gpt-4@preset/x', 'openai/gpt-5:online', 'auto', 'Auto', ''].map(model => ['own-00000004', model, /Not available for Router \(added\), because Crosscheck cannot tell which model gets it\.$/] as const),
  ] as const) {
    s.world.model = model;
    assert.match(s.drafter.noFolders(provider), why);
    for (const more of [{ folders: ['Bookings'] }, { folders: [] }, { last: { ...last, sawFolders: true } }]) refused(s.drafter.prepare({ ...ask, provider, ...more }), why);
    if (provider === 'own-00000004' && (!model || model.startsWith('@'))) continue; // It cannot be asked at all.
    const plan = value(s.drafter.prepare({ ...ask, provider, last: { ...last, sawFolders: false } }));
    assert.match(plan.text, /Bookings may fit/, 'written without the list');
    assert.match(plan.text, /Look in Trips$/, 'his own words stay');
    assert.doesNotMatch(plan.text, /sawFolders/);
  }
  s.world.model = 'openai/gpt-5';
  for (const provider of ['codex', 'claude', 'own-00000002', 'own-00000004']) {
    assert.equal(s.drafter.noFolders(provider), '');
    assert.match(value(s.drafter.prepare({ ...ask, provider, folders: ['Bookings'] })).text, /"Bookings"/);
  }
  assert.equal(s.inputs.length, 0);
});

test('A folder name an AI wrote into the form goes to no AI that may not see folder names, whoever asks', t => {
  const s = setup(t), notHis = [...namesOf(['Bookings/Archive', 'Café'])], ask = { wish: 'Shorter', notHis };
  s.world.model = 'example';
  for (const [part, words, named] of [
    ['instructions', 'Read Bookings/Archive first.', 'Bookings/Archive'], ['job', 'Tidy the ARCHIVE.', 'ARCHIVE'], ['name', 'cafe helper', 'cafe'], ['instructions', '- One\n- Cafe\u0301, then more', 'Cafe\u0301'],
  ] as const) for (const provider of ['perplexity', 'own-00000001', 'own-00000003']) {
    const now = { ...NOW, [part]: words };
    for (const wish of ['Shorter', '']) {
      const no = s.drafter.prepare({ ...ask, wish, provider, now });
      refused(no, /never gets folder names/);
      assert.ok(!no.ok && no.message.includes(`have written: ${named}. `), 'says which');
    }
    assert.ok(value(s.drafter.prepare({ ...ask, provider, now, notHis: [] })).text.includes(JSON.stringify(words)), 'his own go');
    assert.ok(value(s.drafter.prepare({ ...ask, provider, now: { ...now, [part]: withoutNames(words, notHis) } })).text.includes(NO_NAME));
    value(s.drafter.prepare({ ...ask, provider: 'codex', now }));
  }
  assert.equal(s.inputs.length, 0);
});

test('A plan made before the model became one of Perplexity is not sent', async t => {
  const s = setup(t);
  s.world.model = 'example';
  const plan = value(s.drafter.prepare({ provider: 'own-00000004', wish: 'x', now: NOW, notHis: [], folders: ['Bookings'] }));
  s.world.model = 'perplexity/sonar';
  refused(await s.drafter.write(plan, new AbortController()), /changed in the settings/);
  assert.equal(s.inputs.length, 0);
});

test('Only for an added program, the plan says that its answer is on the disk for a while', t => {
  const s = setup(t);
  assert.match(s.plan('own-00000001').disk, /private temporary folder.*deletes the folder when the run ends.*tries again the next time it starts in this vault/);
  for (const { id } of providers) assert.equal(s.plan(id).disk, '');
  s.world.model = 'example';
  assert.equal(s.plan('own-00000002').disk, '');
});

test('An AI that was changed after the look is not asked', async t => {
  const s = setup(t, JSON.stringify(good)), plan = s.plan();
  s.world.model = 'another';
  refused(await s.drafter.write(plan, new AbortController()), /changed in the settings/);
  refused(await s.drafter.write({ ...plan }, new AbortController()), /changed in the settings/);
  assert.equal(s.inputs.length, 0);
});

test('Stop ends it, one at a time, and turning agents off or closing drops it', async t => {
  const s = setup(t), control = new AbortController(), first = s.drafter.write(s.plan(), control);
  refused(await s.drafter.write(s.plan(), new AbortController()), /Another draft/);
  await s.begun();
  control.abort();
  refused(await first, /You stopped it/);
  const second = s.drafter.write(s.plan(), new AbortController());
  await wait(100);
  s.agents.turnOn(false);
  refused(await second, /Nothing was filled in/);
  refused(await s.drafter.write(s.plan(), new AbortController()), /Turn agents on/);
  assert.equal(s.inputs.length, 2);
});

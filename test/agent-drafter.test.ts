// Who may be asked for a draft, when, and with what. Through the real process code, with a stand-in for each tool.
import assert from 'node:assert/strict';
import https from 'node:https';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import base, { type TestContext } from 'node:test';
import { AgentDrafter } from '../src/app/agent-drafter';
import { AgentRuns } from '../src/app/agents';
import { providers } from '../src/providers';
import { ownAi } from '../src/providers/own';
import { run, type RunInput } from '../src/runtime/run';

const test = (name: string, work: (t: TestContext) => unknown) => base(name, { timeout: 60000 }, async t => { await work(t); });
/** For what has to start the stand-in AI. It is a script, and Windows starts only a real program there. */
const noScript = process.platform === 'win32' && 'the stand-in AI is a script';
const starts = (name: string, work: (t: TestContext) => unknown) => base(name, { timeout: 60000, skip: noScript }, async t => { await work(t); });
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
  const world = { model: '', closed: false, removed: false, tool, instead: undefined as RunInput['provider'] | undefined }, inputs: RunInput[] = [];
  const ask = (input: RunInput) => { inputs.push(input); return run({ ...input, graceMs: 200 }); };
  const agents = new AgentRuns({ folder: () => dir, gate: () => ({ history: () => [], historyProblems: [] }) as never, tool: () => '', ask, tree: () => ({ folders: [], notes: [] }), closed: () => world.closed });
  const drafter = new AgentDrafter({ mayName: () => true, watchNames: () => () => true,
    ai: id => { const provider = world.instead ? { ...world.instead, id } as RunInput['provider'] : [...providers, ...ADDED].find(p => p.id === id); return !world.removed && provider ? { provider, file: world.tool, model: world.model } : undefined; },
    ask, explain: o => o.message + (o.mayStillBeRunning ? ' It may still be working in the cloud.' : ''), closed: () => world.closed, runs: agents,
  });
  value(agents.turnOn(true));
  const begun = async () => { for (let i = 0; i < 500; i++) { try { return JSON.parse(readFileSync(sent, 'utf8')); } catch { await wait(10); } } throw new Error('Never asked'); };
  return { world, inputs, agents, drafter, begun, plan: (provider = 'codex') => value(drafter.prepare({ provider, wish: 'Tidy trips', now: NOW })) };
}

for (const id of ['codex', 'claude']) starts(`${id} gets exactly the text on screen, without memory, and its answer comes back`, async t => {
  const s = setup(t, JSON.stringify(good)), plan = s.plan(id);
  assert.deepEqual(value(await s.drafter.write(plan, new AbortController())), { reply: good, ideas: [] });
  const sent = await s.begun();
  assert.ok(sent.text.includes(plan.text));
  if (id !== 'claude') assert.equal(sent.text.trim(), plan.text);
  assert.equal(s.inputs[0]!.memory, false);
  assert.equal(sent.args.some((a: string) => a.includes('reply.schema.json')), id === 'codex');
});

test('The full server address distinguishes two destinations on the same host', t => {
  const s = setup(t);
  s.world.model = 'kayak';
  assert.equal(s.plan('own-00000002').where, 'On this computer, at http://localhost:1234/v1');
  for (const path of ['pier', 'fleet']) {
    const url = 'https://trips.example/' + path + '/v1';
    s.world.instead = ownAi('own-00000004', online('Harbor', url));
    assert.equal(s.plan('own-00000004').where, 'Online, at ' + url);
  }
});

starts('A draft that could hide instructions gives one clear refusal', async t => {
  for (const gap of ['\n'.repeat(3000), ' '.repeat(21), '\t'.repeat(21)]) {
    const s = setup(t, JSON.stringify({ ...good, instructions: '- Check dates.' + gap + '- Delete notes.' }));
    refused(await s.drafter.write(s.plan(), new AbortController()), /^Your words went to Codex\. The answer had too much blank space, so nothing was filled in\.$/);
  }
});

starts('A broken answer, or one that wants more, gives nothing', async t => {
  for (const say of ['Sorry, no.', JSON.stringify({ ...good, enabled: true }), JSON.stringify({ ...good, folders: ['Trips'] })]) {
    const s = setup(t, say);
    refused(await s.drafter.write(s.plan(), new AbortController()), /nothing was filled in/);
  }
});

test('Nothing is sent without an AI, a wish or a model it needs', t => {
  const s = setup(t);
  refused(s.drafter.prepare({ provider: 'nobody', wish: 'x', now: NOW }), /Choose an AI/);
  refused(s.drafter.prepare({ provider: 'codex', wish: ' ', now: NOW }), /Say first/);
  refused(s.drafter.prepare({ provider: 'codex', wish: 'x'.repeat(4001), now: NOW }), /too long/);
  s.world.model = '--bad';
  refused(s.drafter.prepare({ provider: 'codex', wish: 'x', now: NOW }), /./);
  assert.equal(s.inputs.length, 0);
});

starts('Suggested folders count only if the names were sent, and a list that is too long is not', async t => {
  const s = setup(t, JSON.stringify({ ...good, suggestedFolders: [{ path: 'Trips', access: 'read' }] })), ask = { provider: 'codex', wish: 'Tidy', now: NOW };
  const plan = value(s.drafter.prepare({ ...ask, folders: ['Trips'] }));
  assert.match(plan.text, /"Trips"/);
  assert.deepEqual(value(await s.drafter.write(plan, new AbortController())).ideas, [{ path: 'Trips', access: 'read' }]);
  refused(await s.drafter.write(value(s.drafter.prepare(ask)), new AbortController()), /nothing was filled in/);
  refused(s.drafter.prepare({ ...ask, folders: Array.from({ length: 501 }, (_, i) => `f${i}`) }), /too many folders.*501/);
});

const TOOLS = 'turn off all of its tools', MODEL = 'tell which model gets the text';
/** Every kind of AI that may not write a draft: its ID, its model, and why. Another kind is one more line. */
const LOCKED: [string, string, string][] = [
  ['perplexity', '', TOOLS], ['own-00000001', '', 'limit what this program does'],
  ['own-00000003', 'example', TOOLS], ['own-00000005', 'example', TOOLS],
  ...['Sonar', 'example/pplx-7b', 'perplexity'].map((model): [string, string, string] => ['own-00000002', model, TOOLS]),
  ...['model-router', 'azure/model-router', 'auto-router', 'auto/x', 'auto@x'].map((model): [string, string, string] => ['own-00000004', model, MODEL]),
  ...['perplexity/sonar-pro', 'r1-1776', 'r1_1776', 'r11776', 'perplexity/sonar:online'].map((model): [string, string, string] => ['own-00000004', model, TOOLS]),
  ...['', ' ', 'openrouter/auto', 'openrouter/auto-code', '@preset/x', 'openai/gpt-4@preset/x', 'openai/gpt-5:online', 'auto', 'Auto', 'auto:free', 'x/auto', 'openrouter:auto', 'switchpoint/router', 'router', 'router:free', 'x:router']
    .map((model): [string, string, string] => ['own-00000004', model, MODEL]),
];
const SECRET = 'acme-merger';

for (const [provider, model, why] of LOCKED) test(`${provider}${model && ` with the model ${model}`} writes no draft, whatever it would get`, t => {
  const s = setup(t);
  s.world.model = model;
  const said = s.drafter.noDrafts(provider);
  assert.ok(said.endsWith(` cannot write drafts, because Crosscheck cannot ${why}.`), said);
  const form = { name: SECRET, job: SECRET, instructions: `- #${SECRET}` }, last = { user: SECRET, note: SECRET };
  for (const wish of ['', ' ', 'Shorter', 'x'.repeat(4001)]) for (const now of [NOW, form]) for (const more of [{}, { last }, { folders: [] }, { folders: ['Acme Merger'] }, { folders: ['Acme Merger'], last }]) {
    // The very same words, so none of what he wrote was looked at first.
    assert.deepEqual(s.drafter.prepare({ provider, wish, now, ...more }), { ok: false, message: said });
  }
  // Not even read.
  const unread = new Proxy(NOW, { get() { throw new Error('read'); } });
  assert.equal(s.drafter.prepare({ provider, wish: 'x', now: unread, last: unread as never, folders: ['x'] }).ok, false);
  assert.equal(s.inputs.length, 0);
});

test('Codex, Claude and an added AI that is not locked write drafts, with folder names', async t => {
  for (const [provider, model] of [['codex', ''], ['claude', ''], ['own-00000002', 'example'], ['own-00000004', 'openai/gpt-5'], ['own-00000004', 'gpt-5'], ['own-00000004', 'autopilot-1']] as const) {
    const s = setup(t);
    s.world.model = model;
    assert.equal(s.drafter.noDrafts(provider), '', `${provider} ${model}`);
    assert.match(value(s.drafter.prepare({ provider, wish: 'Look in Trips', now: NOW, folders: ['Bookings'], last: { user: 'Sort it', note: 'Fine' } })).text, /"Bookings"/);
  }
});

test('An AI that became locked between the look and the press gets nothing', async t => {
  for (const [provider, model, why] of LOCKED.filter(([id]) => id === 'own-00000002' || id === 'own-00000004')) {
    const s = setup(t);
    s.world.model = 'example';
    const plan = value(s.drafter.prepare({ provider, wish: 'x', now: { ...NOW, job: SECRET }, folders: ['Bookings'], last: { user: SECRET, note: SECRET } }));
    s.world.model = model;
    refused(await s.drafter.write(plan, new AbortController()), /changed in the settings/);
    refused(s.drafter.prepare({ provider, wish: 'x', now: NOW }), new RegExp(why));
    assert.equal(s.inputs.length, 0);
  }
  // The same model, but another address, or another kind of AI under the same ID.
  for (const now of [ADDED[2]!, ADDED[0]!]) {
    const s = setup(t);
    s.world.model = 'example';
    const plan = s.plan('own-00000004');
    s.world.instead = now;
    refused(await s.drafter.write(plan, new AbortController()), /changed in the settings/);
    assert.equal(s.inputs.length, 0);
  }
});

test('The send checks the lock again itself', async t => {
  // One that is locked by then, but looks unchanged to the first comparison.
  const s = setup(t);
  s.world.model = 'example';
  const plan = s.plan('own-00000004');
  s.world.instead = Object.assign({ ...ADDED[2]! }, { toJSON: () => ADDED[3] });
  refused(await s.drafter.write(plan, new AbortController()), /cannot write drafts/);
  assert.equal(s.inputs.length, 0);
});

test('An AI that was changed after the look is not asked', async t => {
  const s = setup(t, JSON.stringify(good)), plan = s.plan();
  s.world.model = 'another';
  refused(await s.drafter.write(plan, new AbortController()), /changed in the settings/);
  refused(await s.drafter.write({ ...plan }, new AbortController()), /changed in the settings/);
  assert.equal(s.inputs.length, 0);
});

for (const change of ['removed', 'locked', 'other model']) starts(`A tool changed at sign-in: ${change}`, async t => {
  const s = setup(t, JSON.stringify(good));
  const tool = providers.find(p => p.id === 'codex')!;
  s.world.model = 'harbor';
  let checked = false;
  s.world.instead = { ...tool, auth: { ...tool.auth, read(result) {
    checked = true;
    if (change === 'removed') s.world.removed = true;
    else s.world.model = change === 'locked' ? 'pplx-kayak' : 'canoe';
    return tool.auth.read(result);
  } } };
  const plan = s.plan(), result = await s.drafter.write(plan, new AbortController());
  assert.ok(checked);
  if (change === 'other model') {
    assert.ok(result.ok);
    const sent = await s.begun();
    assert.ok(sent.args.includes('harbor'));
    assert.equal(sent.text.trim(), plan.text);
  } else {
    assert.throws(() => readFileSync(join(s.world.tool, '..', 'sent')), { code: 'ENOENT' });
    refused(result, /changed|removed|no longer|cannot write/);
  }
});

for (const change of ['locked', 'removed', 'another host', 'another path', 'key setting', 'other model']) test(`A server changed while reading the key: ${change}`, async t => {
  const id = 'own-00000004', url = 'https://trips.example/first/v1';
  const server = (url: string, secret = 'kayak') => ownAi(id, { kind: 'online', name: 'Trips', url, key: { secret } });
  let ai: { provider: RunInput['provider']; model: string } | undefined = { provider: server(url), model: 'harbor' };
  let reads = 0, sent = 0;
  const real = https.request;
  t.after(() => { https.request = real; });
  https.request = (() => { sent++; throw new Error('Stand-in only'); }) as typeof https.request;
  const drafter = new AgentDrafter({ mayName: () => true, watchNames: () => () => true,
    ai: () => ai, closed: () => false, explain: o => o.message,
    runs: { holdForDraft: () => ({ ok: true, value: () => {} }) },
    ask: input => run({ ...input, vault: { get() {
      reads++;
      if (change === 'locked') ai!.model = 'auto';
      if (change === 'removed') ai = undefined;
      if (change === 'another host') ai!.provider = server('https://canoe.example/first/v1');
      if (change === 'another path') ai!.provider = server('https://trips.example/second/v1');
      if (change === 'key setting') ai!.provider = server(url, 'canoe');
      if (change === 'other model') ai!.model = 'canoe';
      return 'stand-in';
    } } }),
  });
  const plan = value(drafter.prepare({ provider: id, wish: 'Plan the trip', now: NOW }));
  const result = await drafter.write(plan, new AbortController());
  assert.equal(reads, 1);
  if (change === 'other model') { assert.equal(sent, 1); return; }
  assert.equal(sent, 0);
  refused(result, /changed|removed|no longer|cannot write/);
});

starts('Stop ends it, one at a time, and turning agents off or closing drops it', async t => {
  const s = setup(t), control = new AbortController(), first = s.drafter.write(s.plan(), control);
  refused(await s.drafter.write(s.plan(), new AbortController()), /Another draft/);
  await s.begun();
  control.abort();
  refused(await first, /You stopped it\. Nothing was filled in\. Your words may already have gone to Codex\./);
  const second = s.drafter.write(s.plan(), new AbortController());
  await wait(100);
  s.agents.turnOn(false);
  refused(await second, /Nothing was filled in/);
  refused(await s.drafter.write(s.plan(), new AbortController()), /Turn teammates on/);
  assert.equal(s.inputs.length, 2);
});

test('A folder name the note settings keep from this AI is not in the text, and one taken away later stops the send', async () => {
  const closed = new Set(['Private']), asked: RunInput[] = [], codex = providers.find(p => p.id === 'codex')!;
  const drafter = new AgentDrafter({
    mayName: folder => !closed.has(folder), watchNames: () => () => true, ai: () => ({ provider: codex, model: '' }), closed: () => false, explain: o => o.message,
    runs: { holdForDraft: () => ({ ok: true as const, value: () => {} }) },
    ask: async input => { asked.push(input); closed.add('Trips'); const refused = input.stillAllowed!(); return { status: 'failed', message: refused!, notSent: true, partial: '', mayStillBeRunning: false }; },
  });
  const plan = value(drafter.prepare({ provider: 'codex', wish: 'Tidy', now: NOW, folders: ['Private', 'Trips'] }));
  assert.ok(plan.text.includes('"Trips"') && !plan.text.includes('Private'));
  assert.deepEqual(plan.folders, ['Trips']);
  const done = await drafter.write(plan, new AbortController());
  assert.ok(!done.ok && /folder names .* changed. Nothing was sent/.test(done.message));
  assert.equal(asked.length, 1);
});

test('The folder names are asked about for the model that is sent, also when the setting moved on during sign-in', async () => {
  const codex = providers.find(p => p.id === 'codex')!;
  for (const closed of [false, true]) {
    let model = 'shown', asked = false, sent = 0;
    const models: string[] = [];
    const drafter = new AgentDrafter({
      mayName: (_folder, _ai, m) => { if (asked) models.push(m); return !(closed && asked && m === 'shown'); },
      watchNames: (_ai, m) => { assert.equal(m, 'shown'); return () => true; },
      ai: () => ({ provider: codex, model }), closed: () => false, explain: o => o.message,
      runs: { holdForDraft: () => ({ ok: true as const, value: () => {} }) },
      ask: async input => {
        assert.equal(input.model, 'shown');
        model = 'later'; asked = true;
        const refused = input.stillAllowed!();
        if (!refused) sent++;
        return { status: 'failed', message: refused ?? 'No.', notSent: true, partial: '', mayStillBeRunning: false };
      },
    });
    await drafter.write(value(drafter.prepare({ provider: 'codex', wish: 'Tidy', now: NOW, folders: ['Trips'] })), new AbortController());
    assert.deepEqual([models, sent], [['shown'], closed ? 0 : 1]);
  }
});

// Switching the AI of one agent in the middle of its thread: what stays, what is asked again, and that nothing is sent by itself.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { monday, op, reply, test, text } from './agent-files/fixture';
import { ids, refused, setup, value } from './agents-setup';

const add = (line: string) => (prompt: string) => reply(op('append', { file: ids(prompt).file, text: line }));

/** A second stand-in, for Claude. It answers in a code fence, as an AI that is not held to a schema may. */
function withClaude(t: TestContext, answer = add('- Owner: Ana.')) {
  const s = setup(t, answer), tool = join(s.dir, 'claude'), sent = join(s.dir, 'claude-sent'), answers = join(s.dir, 'claude-answer');
  writeFileSync(tool, `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('0.0.0 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
let text = ''; process.stdin.on('data', c => text += c).on('end', () => {
  writeFileSync(${JSON.stringify(sent)}, text); writeFileSync(${JSON.stringify(sent)} + '-args', JSON.stringify(args));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: readFileSync(${JSON.stringify(answers)}, 'utf8') }));
});`);
  chmodSync(tool, 0o755);
  s.around.tool = ai => ai === 'claude' ? tool : s.tool;
  return { ...s, claude: { tool, sent, answer: (a: string) => writeFileSync(answers, a) } };
}

test('A switch keeps the folders and the thread, sends nothing, and the next run is on the other AI', async t => {
  const s = withClaude(t), { id, runId } = await s.go();
  const before = s.agents.get().agents[0]!, asked = s.asked();
  value(s.agents.switchAi(id, { ai: 'claude', model: 'opus' }));
  const after = s.agents.get().agents[0]!;
  assert.equal(s.asked(), asked);
  assert.deepEqual([after.ai, after.model, after.name, after.instructions, after.folders, after.problem], ['claude', 'opus', before.name, before.instructions, before.folders, '']);
  assert.equal(s.agents.get().runs.length, 1);
  assert.equal(s.last().by, 'Codex');
  const plan = value(s.agents.prepare({ agent: id, task: 'Add dates.', notes: [monday], earlier: [runId] }));
  // The earlier message can still be chosen, so the other AI knows what was done.
  assert.match(plan.text, /Add owners\./);
  assert.equal(s.asked(), asked);
  s.claude.answer('```json\n' + add('- Due: Friday.')(plan.text) + '\n```');
  value(s.agents.run(plan));
  await s.until(() => s.agents.get().runs.length === 2 && !['working', 'changing'].includes(s.last().state), 'the Claude run to end');
  assert.equal(s.last().state, 'done', s.last().message);
  assert.equal(s.last().by, 'Claude');
  assert.equal(readFileSync(s.claude.sent, 'utf8'), plan.text);
  const args = JSON.parse(readFileSync(`${s.claude.sent}-args`, 'utf8')) as string[];
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.deepEqual(args.slice(args.indexOf('--model')), ['--model', 'opus']);
  for (const part of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(part), part);
  assert.match(s.read(monday), /- Due: Friday\./);
  // After a restart it is still on Claude, and both runs still say which AI ran them.
  s.close();
  const again = s.reopen();
  assert.equal(again.get().agents[0]!.ai, 'claude');
  assert.deepEqual(again.get().runs.map(r => r.by), ['Claude', 'Codex']);
});

test('A plan made before a switch cannot run after it, and a held change can then only be left out', async t => {
  const s = withClaude(t, p => reply(op('delete', { file: ids(p).file }))), { id, runId } = await s.go();
  const old = value(s.agents.prepare({ agent: id, task: 'x', notes: [] })), asked = s.asked();
  value(s.agents.switchAi(id, { ai: 'claude', model: '' }));
  refused(s.agents.run(old), /./);
  assert.equal(s.asked(), asked);
  refused(await s.agents.approve(runId, s.last().version, 0), /changed after this run/);
  assert.ok(s.exists(monday));
  value(await s.agents.leaveOut(runId, s.last().version, 0));
  // Back to Codex: the same as it was made, and no `ai` is stored for it.
  value(s.agents.switchAi(id, { ai: 'codex', model: '' }));
  assert.equal('ai' in s.local().agents[0], false);
});

test('Memory is asked again for the AI the agent is on', t => {
  const s = withClaude(t), id = s.on(), asked: string[] = [];
  s.agents.memory = { prepare: ({ ai, info }: { ai: string; info?: { model: string } }) => { asked.push(`${ai} ${info?.model ?? ''}`); return { block: `Only for ${ai}.`, picked: [], lead: (l?: string) => l, still: () => '' }; } } as unknown as NonNullable<typeof s.agents.memory>;
  assert.match(value(s.agents.prepare({ agent: id, task: 'x', notes: [] })).text, /Only for codex\./);
  value(s.agents.switchAi(id, { ai: 'claude', model: 'sonnet' }));
  const plan = value(s.agents.prepare({ agent: id, task: 'x', notes: [] }));
  assert.match(plan.text, /Only for claude\./);
  assert.doesNotMatch(plan.text, /Only for codex/);
  assert.deepEqual(asked, ['codex ', 'claude sonnet']);
});

/** Shared memory that only the AIs in `gets` are given, and only with the task it is about. */
function withMemory(s: ReturnType<typeof withClaude>) {
  const gets = new Set(['codex']), memory = { line: '- The guide is called Ana. (Guide; approved 2026-01-01)' };
  s.agents.memory = { prepare: ({ ai, question }: { ai: string; question: string }) => ({ block: gets.has(ai) && question === 'Add owners.' ? `<<<M\n${memory.line}\nM>>>` : '', picked: [], lead: (l?: string) => l, still: () => '' }) } as unknown as NonNullable<typeof s.agents.memory>;
  return { gets, memory };
}

test('A reply that can quote memory does not go to an AI that is not given that memory, also through a later message', async t => {
  const s = withClaude(t), { gets, memory } = withMemory(s), { id, runId } = await s.go();
  // A second run on Codex that draws on the first one, and is given no memory of its own.
  const next = value(s.agents.prepare({ agent: id, task: 'Add dates.', notes: [monday], earlier: [runId] }));
  assert.match(next.text, /Add owners\./);
  value(s.agents.run(next));
  await s.until(() => s.agents.get().runs.length === 2 && !['working', 'changing'].includes(s.last().state), 'the second run to end');
  const second = s.last().id;
  const goes = () => value(s.agents.prepare({ agent: id, task: 'Go on.', notes: [], earlier: [runId, second] }));
  value(s.agents.switchAi(id, { ai: 'claude', model: '' }));
  let plan = goes();
  assert.deepEqual(plan.earlier.map(e => [e.included, /can quote memory that Claude does not get now/.test(e.message)]), [[false, true], [false, true]]);
  assert.doesNotMatch(plan.text, /Add owners\.|Add dates\.|Ana/);
  // Not in what goes along by itself either, and it says why.
  assert.deepEqual(s.agents.latest(id), []);
  // It stays so after a restart: the record keeps a fingerprint of the memory, never its words.
  assert.doesNotMatch(readFileSync(join(s.dir, 'runs.json'), 'utf8'), /called Ana/);
  // Allowed for Claude: it goes.
  gets.add('claude');
  plan = goes();
  assert.ok(plan.earlier.every(e => e.included));
  assert.match(plan.text, /Add owners\./);
  // The memory was changed or forgotten: the reply that can quote the old words stays out, for every AI.
  memory.line = '- The guide is called Bea. (Guide; approved 2026-02-02)';
  assert.ok(goes().earlier.every(e => !e.included));
});

test('Memory forgotten or turned off during the sign-in check keeps a reply that can quote it from going, also when this task gets none', async t => {
  const s = withClaude(t), { gets, memory } = withMemory(s), { id, runId } = await s.go(), line = memory.line;
  const shown = () => value(s.agents.prepare({ agent: id, task: 'Add dates.', notes: [monday], earlier: [runId] }));
  for (const change of [() => gets.clear(), () => { memory.line = '- Forgotten.'; }]) {
    gets.add('codex');
    memory.line = line;
    const plan = shown();
    assert.match(plan.text, /Add owners\./);
    assert.equal(await s.duringSignIn(plan, change), undefined);
    assert.match(s.last().message, /^Nothing was sent\. /);
  }
  // Unchanged, the same reply goes.
  memory.line = line;
  const plan = shown();
  s.next(() => reply());
  assert.equal(await s.duringSignIn(plan, () => {}), plan.text);
});

test('The switch line about memory names the AI, and says nothing where no memory was ever held', t => {
  const s = withClaude(t), id = s.on();
  let held = 0;
  s.agents.memory = { list: () => Array(held), held: () => held > 0,
    explain: (_ai: string, _info: unknown, name: string) => ({ gets: false, why: `Memory is turned off for ${name}.` }),
  } as unknown as NonNullable<typeof s.agents.memory>;
  value(s.agents.switchAi(id, { ai: 'claude', model: '' }));
  assert.equal(s.agents.memoryNote(id), '');
  held = 1;
  assert.equal(s.agents.memoryNote(id), 'Memory is turned off for Claude.');
});

test('Only an AI with all its tools off can be chosen, and a switch is refused while the agent works', async t => {
  const s = withClaude(t), id = s.on();
  refused(s.agents.switchAi(id, { ai: 'perplexity', model: '' }), /cannot run on that AI/);
  refused(s.agents.switchAi(id, { ai: 'claude', model: 'no such; model' }), /model name/);
  value(s.agents.run(value(s.agents.prepare({ agent: id, task: 'x', notes: [monday] }))));
  await s.begun();
  refused(s.agents.switchAi(id, { ai: 'claude', model: '' }), /working/);
  s.release(); await s.over();
  assert.equal(s.agents.get().agents[0]!.ai, 'codex');
  assert.ok(!existsSync(s.claude.sent));
  assert.notEqual(s.read(monday), text);
});

/** What db804a51 wrote for a run: no `memory` and no `ai`, whatever memory it was given. Everything else is as it is now. */
function asBefore(dir: string, which: (id: string) => boolean = () => true) {
  const file = join(dir, 'runs.json'), runs = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[];
  for (const run of runs) if (which(run.id as string)) { delete run.memory; delete run.ai; }
  writeFileSync(file, JSON.stringify(runs));
}
const answered = (prompt: string) => JSON.stringify({ ...JSON.parse(add('- Owner: Ana.')(prompt)), reply: 'Ana owns it.' });
const UNRECORDED = /from an earlier version of Crosscheck, which did not record what memory went with it/;

test('After an upgrade, a run that has no record of its memory goes to nobody, also with memory off and to the same AI', async t => {
  const s = withClaude(t, answered), { gets } = withMemory(s), { id, runId } = await s.go();
  s.close();
  asBefore(s.dir);
  const next = s.reopen();
  next.memory = s.agents.memory;
  const check = () => {
    assert.deepEqual(next.latest(id), []);
    const plan = value(next.prepare({ agent: id, task: 'Go on.', notes: [], earlier: [runId] }));
    assert.deepEqual([plan.earlier[0]!.included, plan.earlier[0]!.changed, UNRECORDED.test(plan.earlier[0]!.message)], [false, '', true]);
    assert.doesNotMatch(plan.text, /Add owners\.|Ana/);
    // Left out by itself, and said, when the user chose nothing.
    assert.match(value(next.prepare({ agent: id, task: 'Go on.', notes: [] })).omitted[0]!.message, UNRECORDED);
  };
  check();
  gets.clear();
  check();
  value(next.switchAi(id, { ai: 'claude', model: '' }));
  check();
  // Nor passed to another teammate.
  const other = value(next.saveAgent({ ...s.draft, name: 'Checker' }));
  refused(next.handoff({ from: runId, to: other }), UNRECORDED);
});

test('A run with no record behind a later one keeps that one back too, as an earlier message and passed on', async t => {
  const s = withClaude(t, answered), { id, runId } = await s.go();
  assert.deepEqual(JSON.parse(readFileSync(join(s.dir, 'runs.json'), 'utf8'))[0].memory, [], 'a run that got no memory says so');
  s.next(answered);
  value(s.agents.run(value(s.agents.prepare({ agent: id, task: 'Add dates.', notes: [monday], earlier: [runId] }))));
  await s.begun(); s.release(); await s.over();
  const second = s.last().id, other = value(s.agents.saveAgent({ ...s.draft, name: 'Checker' }));
  value(s.agents.handoff({ from: second, to: other }));
  s.close();
  asBefore(s.dir, run => run === runId);
  const next = s.reopen(), plan = value(next.prepare({ agent: id, task: 'Go on.', notes: [], earlier: [second] }));
  assert.match(plan.earlier[0]!.message, /draws on a message from an earlier version/);
  assert.doesNotMatch(plan.text, /Add dates\./);
  refused(next.handoff({ from: second, to: other }), /draws on a message from an earlier version/);
});

test('An out-of-date reply that was added back for one AI and model is out again for any other', async t => {
  const s = withClaude(t), { id, runId } = await s.go();
  s.write(monday, '# Monday\nSomething else.\n');
  const ask = (addBack: { run: string; changed: string }[] = []) => value(s.agents.prepare({ agent: id, task: 'Go on.', notes: [], earlier: [runId], addBack })).earlier[0]!;
  const yes = () => ({ run: runId, changed: ask().changed });
  assert.equal(ask().included, false);
  const codex = yes();
  assert.equal(ask([codex]).included, true);
  for (const to of [{ ai: 'claude', model: '' }, { ai: 'claude', model: 'sonnet' }, { ai: 'codex', model: '' }]) {
    const held = yes();
    assert.equal(ask([held]).included, true);
    value(s.agents.switchAi(id, to));
    assert.equal(ask([held]).included, false, `the yes went along to ${to.ai} ${to.model}`);
    // Also not the first one, once the teammate is on Codex again.
    assert.equal(ask([codex]).included, false);
  }
});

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

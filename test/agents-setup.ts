// Agents with the real gate, the real process code and a stand-in for Codex.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { FileGate } from '../src/agent-files';
import { AgentRuns, type Around } from '../src/app/agents';
import type { AgentRun, Plan } from '../src/app/agents-contract';
import { run } from '../src/runtime/run';
import { fixture, monday, op, reply } from './agent-files/fixture';

export const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
export const value = <T>(result: { ok: true; value: T } | { ok: false; message: string }): T => { assert.ok(result.ok, result.ok ? '' : result.message); return result.value; };
export const refused = (result: { ok: boolean; message?: string }, message: RegExp) => { assert.equal(result.ok, false); assert.match(result.message!, message); };

/** `answer` gets the text Codex was sent. It can wait for `release`. */
export function setup(t: TestContext, answer: (prompt: string) => string = () => reply()) {
  const f = fixture(t), tool = join(f.dir, 'codex'), sent = join(f.dir, 'sent');
  let closed = false, toolPath = tool, asked = 0, answers = answer;
  const answerFile = join(f.dir, 'answer'), goFile = join(f.dir, 'go'), checking = join(f.dir, 'checking'), hold = join(f.dir, 'hold');
  writeFileSync(tool, `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
if (process.argv[2] === 'login') {
  writeFileSync(${JSON.stringify(checking)}, '');
  const end = () => { console.log('Logged in'); process.exit(0); };
  if (!existsSync(${JSON.stringify(hold)})) end();
  setInterval(() => { if (!existsSync(${JSON.stringify(hold)})) end(); }, 10);
  return;
}
let text = ''; process.stdin.on('data', c => text += c).on('end', () => {
  writeFileSync(${JSON.stringify(sent)}, text); appendFileSync(${JSON.stringify(sent)} + '-args', JSON.stringify(process.argv.slice(2)) + '\\n');
  const go = setInterval(() => { if (!existsSync(${JSON.stringify(goFile)})) return; clearInterval(go);
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: readFileSync(${JSON.stringify(answerFile)}, 'utf8') } }));
    console.log(JSON.stringify({ type: 'turn.completed' })); }, 10); });`);
  chmodSync(tool, 0o755);
  const around: Around = {
    folder: () => f.dir, gate: history => new FileGate({ ...f.options, history: `${history}-agents` }),
    tool: () => toolPath, closed: () => closed,
    ask: input => { asked++; return run({ ...input, graceMs: 200 }); },
    tree: () => ({ folders: ['Shop', 'Archive', 'Other', 'Shop/Answers'], notes: [monday, 'Shop/April/Plan.md', 'Archive/April.md', 'Other/Other.md'] }),
  };
  const agents = new AgentRuns(around);
  agents.start();
  const draft = { name: 'Editor', job: 'Turn notes into briefs', instructions: 'Keep it short.', model: '', enabled: true,
    folders: [{ path: 'Shop', edit: true, create: true }, { path: 'Archive', edit: false, create: false }] };
  const release = () => { writeFileSync(answerFile, answers(readFileSync(sent, 'utf8'))); writeFileSync(goFile, ''); };
  const until = async (test: () => boolean, what = 'the run to get there') => { for (let i = 0; i < 1000 && !test(); i++) await wait(10); assert.ok(test(), `Waited in vain for ${what}`); };
  const begun = () => until(() => existsSync(`${sent}-args`), 'Codex to be asked');
  /** Runs a plan, does something while its sign-in check still waits, and lets it end. Says what was sent, if anything. */
  const duringSignIn = async (plan: Plan, change: () => void, from = agents) => {
    for (const file of [checking, sent, `${sent}-args`]) rmSync(file, { force: true });
    writeFileSync(hold, '');
    value(from.run(plan));
    await until(() => existsSync(checking), 'the sign-in check');
    change();
    writeFileSync(answerFile, answers('')); writeFileSync(goFile, ''); rmSync(hold);
    await over(from);
    return existsSync(sent) ? readFileSync(sent, 'utf8') : undefined;
  };
  const last = (from = agents): AgentRun => from.get().runs[0]!;
  const over = (from = agents) => until(() => !['working', 'changing'].includes(last(from).state), 'the run to end');
  const on = () => { value(agents.turnOn(true)); return value(agents.saveAgent(draft)); };
  /** From nothing to an ended run. */
  const go = async (notes = [monday], task = 'Add owners.') => {
    const id = on(), plan = value(agents.prepare({ agent: id, task, notes }));
    const runId = value(agents.run(plan));
    await begun(); release(); await over();
    return { id, plan, runId, run: last() };
  };
  /** Makes the stand-in wait again, for one more run with another answer. */
  const next = (answer: (prompt: string) => string) => { answers = answer; for (const file of [goFile, sent, `${sent}-args`]) rmSync(file, { force: true }); };
  return { ...f, agents, around, draft, tool, sent, release, begun, over, duringSignIn, last, on, go, until, next,
    close: () => { closed = true; }, reopen: () => { closed = false; const next = new AgentRuns(around); next.start(); return next; },
    setTool: (path: string) => { toolPath = path; }, asked: () => asked, file: join(f.dir, 'agents.json'), local: () => JSON.parse(readFileSync(join(f.dir, 'agents.json'), 'utf8')) };
}
export const ids = (prompt: string) => ({
  file: / id="([^"]+)" name="Monday\.md"/.exec(prompt)?.[1] ?? null, folder: /^- (\S+): Shop$/m.exec(prompt)?.[1] ?? null,
});
export const both = (prompt: string) => {
  const { file, folder } = ids(prompt);
  return reply(op('append', { file, text: '- Owner: Ana.' }), op('create', { folder, name: 'Handoff.md', text: '# Handoff\nCall Ana.' }));
};

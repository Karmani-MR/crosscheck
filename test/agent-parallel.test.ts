import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { AgentRuns } from '../src/app/agents';
import { monday, op, reply } from './agent-files/fixture';
import { refused, setup, value } from './agents-setup';

/**
 * A Codex that tells runs apart by their task: "[name]" in it. It waits for `answer(name, text)`.
 * Everything else is real: the process code, the gate and the history.
 */
function many(t: TestContext) {
  const s = setup(t), box = s.dir;
  writeFileSync(s.tool, `#!${process.execPath}
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
if (process.argv[2] === 'login') { console.log('Logged in'); process.exit(0); }
let text = ''; process.stdin.on('data', c => text += c).on('end', () => {
  const name = /\\[(\\w+)\\]/.exec(text)[1], box = ${JSON.stringify(box)};
  writeFileSync(join(box, 'asked-' + name), text);
  const go = setInterval(() => { const file = join(box, 'say-' + name); if (!existsSync(file)) return; clearInterval(go);
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: readFileSync(file, 'utf8') } }));
    console.log(JSON.stringify({ type: 'turn.completed' })); }, 10); });`);
  chmodSync(s.tool, 0o755);
  value(s.agents.turnOn(true));
  const agent = (name: string, more: Partial<typeof s.draft> = {}) => value(s.agents.saveAgent({ ...s.draft, name, ...more }));
  const plan = (id: string, name: string, notes: string[] = []) => value(s.agents.prepare({ agent: id, task: `Do it [${name}]`, notes }));
  const asked = (name: string) => s.until(() => existsSync(join(box, 'asked-' + name)), `${name} to be asked`);
  const prompt = (name: string) => readFileSync(join(box, 'asked-' + name), 'utf8');
  const answer = (name: string, text: string | ((prompt: string) => string) = reply()) =>
    writeFileSync(join(box, 'say-' + name), typeof text === 'string' ? text : text(prompt(name)));
  const run = (id: string, from = s.agents) => from.get().runs.find(r => r.id === id)!;
  const done = (id: string) => s.until(() => !['working', 'changing'].includes(run(id).state), 'a run to end');
  const sent = () => readdirSync(box).filter(f => f.startsWith('asked-')).length;
  return { ...s, agent, plan, seen: asked, answer, run, done, sent };
}
const fileId = (prompt: string, name: string) => new RegExp(` id="([^"]+)" name="${name}"`).exec(prompt)![1]!;
const folderId = (prompt: string, name: string) => new RegExp(`^- (\\S+): ${name}$`, 'm').exec(prompt)![1]!;
const append = (note: string, text: string) => (prompt: string) => reply(op('append', { file: fileId(prompt, note), text }));
const plans = 'Shop/April/Plan.md';

test('Three agents work at once, each with its own press, receipt and undo; a fourth waits', async t => {
  const s = many(t), [a, b, c, d] = ['A', 'B', 'C', 'D'].map(name => s.agent(name));
  const before = [s.read(monday), s.read(plans)];
  const planA = s.plan(a!, 'a', [monday]), planB = s.plan(b!, 'b', [plans]), planC = s.plan(c!, 'c'), planD = s.plan(d!, 'd');
  // Preparing sends nothing, and nothing runs that was not pressed for.
  assert.equal(s.sent(), 0);
  const ra = value(s.agents.run(planA)), rb = value(s.agents.run(planB));
  await s.seen('a'); await s.seen('b');
  assert.equal(s.sent(), 2);
  const rc = value(s.agents.run(planC));
  refused(s.agents.run(planD), /3 agents are working/);
  assert.equal(s.agents.get().runs.filter(r => r.state === 'working').length, 3);
  refused(s.agents.saveAgent({ ...s.draft, name: 'A2' }, a), /Stop it first/);
  refused(s.agents.removeAgent(b!), /Stop it first/);
  refused(s.agents.holdForDraft(new AbortController()), /An agent is working/);
  await s.seen('c');
  s.answer('a', append('Monday.md', 'From A.')); s.answer('b', append('Plan.md', 'From B.')); s.answer('c');
  await Promise.all([ra, rb, rc].map(s.done));
  assert.deepEqual([ra, rb, rc].map(id => s.run(id).state), ['done', 'done', 'done']);
  assert.match(s.read(monday), /From A/); assert.match(s.read(plans), /From B/);
  assert.equal(s.run(ra).changes.length, 1);
  // The plan that was refused for the cap is still good, for one press.
  const rd = value(s.agents.run(planD));
  refused(s.agents.run(planD), /already used/);
  await s.seen('d'); s.answer('d'); await s.done(rd);
  value(await s.agents.undo(ra, s.run(ra).version));
  assert.equal(s.read(monday), before[0]); assert.match(s.read(plans), /From B/);
  value(await s.agents.undo(rb, s.run(rb).version));
  assert.equal(s.read(plans), before[1]);
});

test('Two runs never have the same note to change; reading it beside a writer is fine', async t => {
  const s = many(t), a = s.agent('A'), b = s.agent('B');
  const reader = s.agent('R', { folders: [{ path: 'Shop', edit: false, create: false }] });
  const first = s.plan(a, 'a', [monday]), second = s.plan(b, 'b', [monday]), reads = s.plan(reader, 'r', [monday]);
  const ra = value(s.agents.run(first));
  refused(s.agents.run(second), /A is working and may change Shop\/Monday\.md/);
  const rr = value(s.agents.run(reads));
  await s.seen('a'); await s.seen('r');
  s.answer('a', append('Monday.md', 'From A.')); s.answer('r');
  await s.done(ra); await s.done(rr);
  assert.equal(s.sent(), 2);
  // The text made before the other run changed the note is not sent.
  refused(s.agents.run(second), /changed\. Look at the text again/);
});

test('An agent that may edit the whole vault changes notes only by itself', async t => {
  const s = many(t), a = s.agent('A'), all = s.agent('All', { folders: [{ path: '.', edit: true, create: true, whole: true } as never] });
  const narrow = s.plan(a, 'a', [monday]), wide = s.plan(all, 'w', [plans]);
  const ra = value(s.agents.run(narrow));
  refused(s.agents.run(wide), /changes notes only by itself/);
  await s.seen('a'); s.answer('a'); await s.done(ra);
  const rw = value(s.agents.run(s.plan(all, 'w', [plans])));
  refused(s.agents.run(s.plan(a, 'a2', [monday])), /changes notes only by itself/);
  await s.seen('w'); s.answer('w'); await s.done(rw);
});

test('Answers that arrive together change notes one run after the other, and the same new name is never written twice', async t => {
  const s = many(t), a = s.agent('A'), b = s.agent('B');
  const ra = value(s.agents.run(s.plan(a, 'a'))), rb = value(s.agents.run(s.plan(b, 'b')));
  await s.seen('a'); await s.seen('b');
  const create = (text: string) => (prompt: string) => reply(op('create', { folder: folderId(prompt, 'Shop'), name: 'Handoff.md', text }));
  s.answer('a', create('From A.')); s.answer('b', create('From B.'));
  await s.done(ra); await s.done(rb);
  const states = [ra, rb].map(id => s.run(id).changes[0]!.state).sort();
  assert.deepEqual(states, ['applied', 'conflict']);
  const winner = s.run(ra).changes[0]!.state === 'applied' ? ra : rb, loser = winner === ra ? rb : ra;
  const text = s.read('Shop/Handoff.md');
  // Undo of the one that wrote nothing leaves the other's note alone.
  await s.agents.undo(loser, s.run(loser).version, { trash: true });
  assert.equal(s.read('Shop/Handoff.md'), text);
  value(await s.agents.undo(winner, s.run(winner).version, { trash: true }));
  assert.ok(!existsSync(join(s.root, 'Shop/Handoff.md')));
});

test('While any agent works, nothing is approved, left out or undone; one press approves one change', async t => {
  const s = many(t), a = s.agent('A'), b = s.agent('B');
  const ra = value(s.agents.run(s.plan(a, 'a', [monday, plans])));
  await s.seen('a');
  s.answer('a', prompt => reply(...['Monday.md', 'Plan.md'].map(note => op('delete', { file: fileId(prompt, note) }))));
  await s.done(ra);
  const version = s.run(ra).version;
  assert.deepEqual(s.run(ra).changes.map(c => c.state), ['held', 'held']);
  const rb = value(s.agents.run(s.plan(b, 'b')));
  refused(await s.agents.approve(ra, version, 0), /being changed/);
  refused(await s.agents.leaveOut(ra, version, 0), /being changed/);
  refused(await s.agents.undo(ra, version), /being changed/);
  await s.seen('b'); s.answer('b'); await s.done(rb);
  // Two presses on the same screen: the second never approves the next one.
  const both = await Promise.all([s.agents.approve(ra, version, 0), s.agents.approve(ra, version, 0)]);
  assert.deepEqual(both.map(r => r.ok), [true, false]);
  refused(await s.agents.approve(ra, version, 1), /changed just now/);
  assert.deepEqual(s.run(ra).changes.map(c => c.state), ['applied', 'held']);
  assert.ok(existsSync(join(s.root, plans)));
});

test('Stop ends only its own run; turning agents off stops every run and nothing is changed', async t => {
  const s = many(t), ids = ['A', 'B', 'C'].map(name => s.agent(name)), before = s.read(monday);
  const [ra, rb, rc] = ids.map((id, i) => value(s.agents.run(s.plan(id, 'abc'[i]!, i ? [] : [monday]))));
  await s.seen('a'); await s.seen('b'); await s.seen('c');
  s.agents.stop(rb!);
  await s.done(rb!);
  assert.equal(s.run(rb!).state, 'stopped');
  assert.deepEqual([ra!, rc!].map(id => s.run(id).state), ['working', 'working']);
  value(s.agents.turnOn(false));
  value(s.agents.turnOn(true));
  s.answer('a', append('Monday.md', 'Too late.')); s.answer('c');
  await s.done(ra!); await s.done(rc!);
  assert.deepEqual([ra!, rc!].map(id => s.run(id).state), ['stopped', 'stopped']);
  assert.equal(s.read(monday), before);
});

test('After a crash every unfinished run is marked cut off, nothing is sent again, and the files are as before', async t => {
  const s = many(t), ids = ['A', 'B', 'C'].map(name => s.agent(name));
  const runs = ids.map((id, i) => value(s.agents.run(s.plan(id, 'abc'[i]!, i ? [] : [monday]))));
  await s.seen('a'); await s.seen('b'); await s.seen('c');
  const saved = JSON.parse(readFileSync(join(s.dir, 'runs.json'), 'utf8'));
  assert.deepEqual(saved.map((r: { stage: string }) => r.stage), ['working', 'working', 'working']);
  // The same folder, read by a fresh start, as after a crash.
  const again = new AgentRuns(s.around); again.start();
  for (const id of runs) {
    assert.equal(s.run(id, again).state, 'interrupted');
    assert.match(s.run(id, again).message, /Nothing was sent again/);
  }
  assert.equal(s.sent(), 3);
  // The record keeps the shape it had.
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(s.dir, 'agents.json'), 'utf8'))), ['on', 'agents']);
  for (const id of runs) s.agents.stop(id);
  for (const id of runs) await s.done(id);
});
